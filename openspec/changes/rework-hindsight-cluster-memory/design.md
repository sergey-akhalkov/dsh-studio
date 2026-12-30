# Design

## Context

See `proposal.md` for motivation and the delta specs for behavior contracts. Today `plugin-hindsight` imports the official DSH integration, sets local connection defaults, starts an installer-provisioned `hindsight-embed` daemon, and runs a local exporter with history and attachments disabled by default. Remote Agents owns a Raft cluster with strict voter quorum, authenticated encrypted mesh RPC, and owner proofs. Telegram Bridge creates its own Raft node and Hub; without quorum the Hub checks `isActiveLeader()`, proposes state through Raft, and polls Telegram only while active. DSH already provides a local credential seam (`ctx.credentials`) backed by an owner-only file. The pinned DSH 0.4.0-rc.1 client slot contract also supports plugin-registered `settings.section` and `settings.section.icon` entries, the Host `webServer` accepts same-origin routes requiring peer authentication, and `ctx.credentials` exposes `describe`/`set` for environment references plus `describeRecord`/`readRecord`/`modifyRecord`/`deleteRecord` for plugin-owned records without returning secret values to configuration UIs.

## Goals / Non-Goals

**Goals:**

- One authoritative Hindsight memory writer per cluster, with every PC using a stable loopback gateway.
- Plugin-owned runtime provisioning, verification, rollback, and supervision on Windows.
- Safe normal Raft behavior for 1/2/3 voters plus the owner-approved two-voter emergency ownership and returning-node rule.
- One remote Git memory repository, full verified generations, local clones on every PC, automatic restore and automatic conflict reconciliation.
- A product-native Hindsight Settings section with guided first-run setup, write-only credential handoff, reconfiguration and recovery.
- Cluster-wide settings and exportable credentials delivered to new trusted nodes.
- The same two-voter failover rule for Telegram Hub with durable local state.

**Non-Goals:**

- A shared or replicated PostgreSQL service, or byte-exact physical database images.
- Changing Raft quorum, owner authority, orchestration board authority, or membership rules.
- An external arbiter or a single external Telegram gateway (documented alternative only).
- Semantic LLM-based conflict resolution or a manual conflict queue.
- Escalation notifications; Observability consumes exposed state later.
- Automatic merging of legacy per-PC memory banks or choosing their initial repository.

## Decisions

### Runtime preparation and supervision

The plugin owns a private versioned runtime under its own data root: managed `uv`, managed Python, isolated tool environment, `hindsight-embed` plus matching `hindsight-api`, and a manifest recording versions and checksums. It stages the latest stable compatible pair on every potential writer, runs candidate verification on a temporary database, and keeps the previous working generation. Activating a candidate that may migrate the database schema requires a recoverable data backup first; rollback restores both runtime and data when needed.

Hindsight runs with an isolated home and per-activation instance directory (never reusing a stale post-demotion database), `HINDSIGHT_API_HOST=127.0.0.1`, a private port, idle timeout disabled, and upstream daemon auto-update disabled. Health requires matching `/version` and `/health` with a connected database. Consecutive failures stop only the plugin-owned process and restart with backoff; provider credential/quota failures produce a problem state without a restart loop; foreign listeners are never reused or terminated. The installer no longer installs or starts Hindsight.

Alternatives: install pinned Hindsight from the installer (rejected: duplicates runtime, cannot auto-update); call `uvx hindsight-embed@latest` from the upstream daemon mode (rejected: lazy start, no supervision/rollback control, uncontrolled runtime).

### Leader-only memory and gateway

Every PC runs a stable loopback gateway and configures the official client to use it. The official client package stays exact-pinned and its lifecycle, tools, and companion skill stay upstream-owned. Because upstream computes its config path at module load and a file overrides environment, the wrapper generates an effective config before dynamically importing the official DSH module: non-connection preferences are preserved, while connection fields at the top level, `harnesses.dsh`, `paths`, and `banks` are forced to the gateway. This prevents a legacy `coding-agent.json` pointing at `127.0.0.1:8888` or Cloud from bypassing cluster routing.

Every request carries the writer identity and ownership generation. The writer checks active ownership and an allowlist of memory routes before forwarding to loopback Hindsight and rechecks ownership before returning a result. A mid-call loss returns an unavailable response, not a success confirmation. Hindsight API is never exposed on a LAN interface. Without Remote Agents the PC runs standalone; configured cluster mode never falls back to independent local memory on quorum loss.

### Capability failover and voter counts

Control-plane Raft remains unchanged: strict majority, active leader lease, term/epoch fencing, and owner-only mutations. Memory writing and Telegram Hub polling become separate cluster capabilities governed by a shared failover policy:

- One voter: the single voter may own the capability directly.
- Three voters: strict Raft majority; no-quorum capability capture is disabled.
- Two voters: each voter measures authenticated contact with the other voter; a non-owner counts the owner's responses and the owner counts the other voter's responses. After the configurable timeout (default five minutes) without such contact, the surviving voter may become an emergency capability owner. When the follower disappears, the owner loses its Raft lease immediately, stops control-plane authority, and may resume only the capability as emergency owner after the timeout; a cold-started lone voter waits the full timeout from startup.

Emergency ownership is capability-scoped, requires a fresh restore/journal and durable state before serving, and grants no membership, trust, owner-proof, orchestration, or lead-session authority. A node returning after an absence longer than the timeout checks known peers and current ownership before serving or polling; if a newer owner exists it becomes a follower and synchronizes. Membership changes use existing joint consensus; temporary absence or sleep never removes a voter.

When two working voters are partitioned, both may activate emergency ownership after the timeout. The system explicitly reports this state; it does not claim single-owner safety under partition. The owner chose this availability trade-off over blocking both PCs.

Alternatives: lowering the Raft majority or auto-shrinking voters (rejected: would break control-plane safety and owner decisions); an external arbiter (deferred: not chosen for current scope); doing nothing for two voters (rejected: Telegram and memory stop when one of two PCs is offline).

### Telegram Bridge emergency Hub

Telegram Bridge keeps its own Raft/Hub and outbound-only bot polling. With two voters and one PC offline, the remaining node activates an emergency Hub under the same timeout and returning-node rules. Because `raft.propose` requires quorum, emergency mode needs a separate durable local journal for received updates, offsets, accepted Connector events, outbox items, send outcomes, topics, and interactions. Updates are durably stored before advancing the offset; queued sends with unknown outcomes are not resent blindly. When quorum returns, the journal is reconciled with the selected Hub before normal polling resumes. A returning former Hub cannot call `getUpdates` until its ownership check completes.

During a symmetric partition two Hubs may poll one bot token, causing `getUpdates` conflicts, duplicate effects, or unavailable updates. This residual risk is exposed and documented; a strict single-consumer design would need an external arbiter or single gateway and is outside this change.

Text, topics, questions, approvals, and commands work through the durable emergency journal; `telegram_send_file` remains limited to a normal active leader lease and returns an explicit unavailable error in emergency-only ownership. `cluster-mesh` retains strict Raft election and lease fencing for control-plane operations and records only the capability-ownership exception for the two-voter Telegram Hub.

### Cluster plugin services, settings, and secrets

Remote Agents exposes a narrow service for leadership status/subscription, allowlisted peer RPC registration, calls to the current writer, replicated non-secret settings, capability metadata/readiness, and separate secret delivery. Non-secret global settings (remote URL/branch, schedule, timeouts, provider/model, runtime channel) are versioned per plugin namespace in replicated state; Hindsight uses namespace `hindsight-memory` schema version 1 defined below. Machine-local paths and ports stay local. Secret values or ciphertext bundles never enter Raft commands/state/snapshots, logs, join-admission files, or UI payloads.

A trusted node delivers exportable credentials over authenticated encrypted mesh after approved join; each recipient stores them only in its local DSH credential record and acknowledges only a revision/hash. Offline nodes catch up on reconnect. New nodes must complete settings, secret, runtime, and verified repository preparation before reporting ready. Revocation stops later delivery but cannot erase already delivered copies, so exported Git/LLM credentials require rotation; hardware-bound or non-exportable credentials are refused for delivery. The DSH local credential file is owner-only but not encrypted at rest, which is the accepted boundary unless a stronger provider is added later.

### Settings page, schema, first-run and credentials

The chosen Hindsight Settings surface is a root-scoped `settings.section` contributed by a new `./client` export and `dsh.client` manifest entry of `plugin-hindsight`, with id `hindsight-memory`, localized label “Hindsight memory”, and an optional matching `settings.section.icon`. It is registered independently of Remote Agents so standalone PCs can still see local memory state and credentials. The Client reads and changes state only through plugin-owned same-origin Host routes under `/plugins/dsh-studio-hindsight/` with required peer authentication, following the shipped routing pattern. The Host enforces schema validation and owner authority; the browser never accesses Raft, credentials records, or Git directly. DSH owns the real Settings shell and dialog behavior; the prototype's demo bar and faded application background are presentation scaffolding only.

**Replicated settings object.** The cluster settings namespace is `hindsight-memory`, version 1, with complete-object validation:

```json
{
  "schemaVersion": 1,
  "enabled": true,
  "remote": { "url": null, "branch": null },
  "backup": { "scheduleMinutes": 5 },
  "llm": { "provider": "deepseek", "model": "deepseek-chat" },
  "failover": { "absenceTimeoutMs": 300000 },
  "outage": { "escalationThresholdMs": 10800000 }
}
```

- `schemaVersion` is exactly `1`; unknown fields are rejected. `enabled` controls the Hindsight row without changing stored memory.
- `remote.url` is required before cluster initialization and accepts `https://`, `ssh://`, or `git@host:path` Git remotes; local paths and `file://` URLs are rejected for a clustered backup because the remote must survive loss of a PC. `remote.branch` is a nonempty Git branch name validated with Git ref rules. Demo values `acme/hindsight-memory.git` and `cluster-memory` are synthetic prefills, not defaults.
- `backup.scheduleMinutes` accepts `5`, `15`, or `60`, default `5`. Every schedule uses the same full-generation pipeline and durability boundary.
- `llm.provider` and `llm.model` are nonempty strings; the initial verified pair is DeepSeek `deepseek-chat`. Provider/model settings are replicated even though the approved first-run wizard shows only credential readiness. Advanced failover and outage fields are positive integer milliseconds with the defaults shown above; they are replicated and consumed by capability ownership and the future Observability escalation event, and have no new screen in this change.
- Machine-local runtime root, isolated activation directory, private loopback port, local mirror path, installed-runtime manifest, and active instance identity are absent from this object and replicated state. Standalone mode stores the same non-secret shape in machine-local plugin settings and requires neither a Git remote nor owner proof; configuring a cluster replaces local policy with replicated policy and standalone is never used as fallback.
- Cluster writes carry the expected settings revision and require owner authorization; a non-owner sees a read-only page with the reason and cannot initialize, reconfigure, or write credentials. A stale revision returns a conflict diagnostic and the latest settings; the draft is preserved for review rather than overwritten.

**Credential storage and handoff.** The Credentials dialog is a plugin-owned modal backed by Host routes and DSH's credential service. Responses contain only `configured`, `writable`, source, and masked-or-absent status; they never carry a secret value. DeepSeek's memory-extraction key is the DSH credential reference `HINDSIGHT_API_LLM_API_KEY` (`describe`/`set`). An HTTPS Git access token is the plugin-owned record `dsh-studio-hindsight/git-access-token` (`modifyRecord`), used only for Hindsight's own Git commands through an ephemeral credential helper so it is never placed in argv, logs, or tracked configuration. A working node-local Git Credential Manager/SSH setup also satisfies Git access for that node and is reported as configured; that source is non-exportable and is not delivered. Exportable LLM keys and stored Git tokens are sent only over the authenticated encrypted peer channel after join and written to each recipient's local DSH credential store, matching the existing separate-secret-delivery design. Missing or unreadable credentials keep the node unready and never produce a false `Configured` status.

The credential dialog shows both rows, a `Configured`/`Not configured` badge and cause, `Save` on missing rows, and `Replace`/`Cancel` on configured rows. Inputs are masked `password` fields with `autocomplete="new-password"`; empty submission shows an inline error and keeps focus. A successful save clears the input, updates only status, announces completion, and leaves the repository draft and wizard step intact. A failed store write keeps the masked draft only in the open dialog for retry, names the cause, and never logs or persists it. Closing or cancelling discards the unsaved secret draft.

**Status-first page and recovery.** Loading renders an explicit checking state and never an optimistic Ready. Standalone shows local memory health and that no backup remote is required. A configured cluster with no generation shows the Not set up card, “Set up cluster memory”, “Open credentials”, a three-step explanation, and that existing PC memory is not auto-merged. Ready shows writer, last complete backup, mirror state, “Back up now”, “Reconfigure”, “Open credentials”, the full backed-up contents and two-voter failover note. Remote outage shows “Backup delayed”, that PC-1 keeps serving, last complete backup age, queued local changes, “Check remote now” and “Back up locally now”. Restore blocked shows “Memory is not available”, that no empty database was opened, writer/remote identity, “Retry restore” and “Review settings”. Every action has a visible in-progress state with duplicate submission disabled, then updates from Host verification and announces success or failure; retries never auto-bootstrap.

**Three-step wizard.** Repository validates URL, branch and schedule on Continue and preserves values on inline errors. Credentials shows both rows, blocks Continue while either is missing or unreadable, and opens the credential dialog without losing the repository draft. Initialize shows the repository, branch, schedule, full backup contents and credential status; its primary action is the explicit owner-authorized “Initialize memory” in setup mode or “Save changes” in edit mode. Initialization displays progress, opens memory only after the first complete verified generation is published, restores an existing valid generation instead of creating empty memory, and reports failure with a retry path and no empty database. Reconfigure opens the same wizard prefilled; Cancel returns unchanged, and Save changes verifies before committing while current memory remains available. Back returns to the prior step with values intact. No credential value or bootstrap action runs from viewing the page.

The section and dialog use labelled controls, visible keyboard focus, Enter-to-save in credential fields, dialog title/modal semantics with focus restoration, a polite live region for busy/results, and semantic status colors plus text. Forms become single-column at narrow widths, wizard steps wrap, and primary actions and credential inputs do not clip horizontally. Motion is disabled under reduced-motion preference.

### Approved reference and choice evidence

- **Base**: fresh `origin/main` at `4959b05e0ccadb0bb2cca0c9795ef6036413d018`, change branch `rework-hindsight-cluster-memory`.
- **Three variants shown**: A, a dedicated Hindsight Settings page with an inline form and confirmation sheet; B, a Hindsight tab inside Remote agents with a status strip and nested empty card; C, a status-first page with a three-step guided setup and recovery flow. All three were built as self-contained clickable HTML prototypes in the shipped DSH Settings visual language and verified together (18/18 browser checks, desktop and 390 px, zero runtime errors). Their ready screens and clickable prototypes were presented with controls for Ready, First run, Remote outage and Restore error; C additionally demonstrated the wizard steps, missing credentials and error states in the screenshots shown before approval. Only C is retained as the approved reference.
- **One choice**: the owner selected “C — статус и мастер настройки” on 2026-12-30T12:46:21+03:00. Variant C was then revised to add the missing-credentials state, write-only entry/replacement and return-to-wizard handoff; the owner approved that revision on 2026-12-30T12:53:22+03:00. Approval is for the interface direction and this elaboration, not yet for the plan or implementation.
- **Approved revision**: `c-2026-12-30.2`, SHA-256 `955BD65D5609EFF23B9878EBEE1AF39DF81B416721934BE92C43789461E6768E`.
- **Tracked artifacts**: [self-contained approved prototype](design/approved/index.html), [approval and capture index](design/approved/README.md), [browser verification results](design/approved/verification.json), and state captures under [design/approved/shots](design/approved/shots/): Ready, First run, wizard steps 1–3, initializing, credentials missing, credentials sheet missing/configured, Remote outage, Restore error, and narrow Ready/wizard captures.
- **Approved states and flows**: status-first Ready / Not set up / Backup delayed / Restore blocked screens; three-step Repository → Credentials → Initialize flow; explicit Initialize memory; Reconfigure with Cancel and Save changes; missing credentials blocking Continue; masked write-only entry, validation, save, Replace/Cancel and return to the same wizard step; busy states, error recovery, and narrow layout.
- **Plan boundaries**: the prototype shows a configured two-PC cluster with synthetic values, Git access as configured and masked inputs never populated with a secret. Standalone, non-owner read-only, unreadable credential store, save conflict, and Host-verification error states are required by the delta specs using the same shipped components and status patterns; they do not add a new navigation structure. Advanced timeout/provider fields have no new screen in this change.

### Snapshot generations and conflict resolution

The active leader's database is the source of truth; Git stores published generations and recovery material. Each generation has a manifest with source bank ids, schema/server versions, per-bank export timestamps, file checksums, parent lineage, content hash, writer node/generation, and logical clock of included memory mutations. Export timestamps and Git commit time do not decide freshness: re-exporting an older unchanged database later must not look newer.

On divergence, the fresher whole-memory generation wins by data version and lineage; equal versions use a deterministic tie-break (node identity or content hash). The losing generation is retained in durable quarantine/archive with the comparison record. After the winner is restored, the active writer automatically merges provably new documents from the loser: only documents absent from the common ancestor and winner, with no deletion marker, are imported through a filtered document-only transfer archive using Hindsight merge with conflict skip. Pages, mental models, bank configuration, and other derived or conflicting records from the loser are not imported into an existing target. Changed documents, facts, observations, deletions, and conflicts remain the winner's; no manual conflict queue is presented. A failed merge does not block serving and keeps the loser archive.

Git publication creates an immutable generation and advances the remote branch only by fast-forward push with an expected remote head. Existing automatic fetch/rebase of memory snapshots must be disabled; a rejected push triggers ownership/remote-state checks and conflict resolution rather than mixing JSON files.

Alternatives: manual merge queue (rejected by owner); automatic semantic merge of conflicting documents (deferred: complex and can produce contradictory memory); keeping all evidence on every PC in a local layer (rejected: contradicts one active Hindsight writer requirement).

### Full backup transport

Chosen format: expanded Hindsight transfer archives with `include_data=true`, `include_bank_config=true`, `include_history=true`, and all attachment bytes retained locally (client requests full data/configuration and keeps every optional section). This covers documents, chunks, facts, observations, entities/links, curated/invalidated history, mental models and refresh history, pages, directives, webhooks, bank config, audit/LLM history, and attachments. Embeddings and internal database IDs are not carried; they are derived and rebuilt on import. Pending/processing operations remain in history but are not resumed automatically; clients or idempotent operations may retry safely.

A physical/logical `pg_dump` of pg0 was considered and deferred: it would preserve exact embeddings and queue rows but adds version-coupled database backup/restore, separate blob consistency, chunking, and substantially more operational complexity. The chosen transfer archive preserves memory information without that machinery and keeps the target interval (5 minutes) and last complete remote generation as the accepted durability boundary. The remote is the independent copy that protects against whole-PC loss; every PC also maintains a local clone mirror.

Only the active writer exports and pushes. Each cycle validates all banks before publishing; a partial export/upload never replaces the previous valid generation. Previous generations remain in Git history. Remote failure leaves the writer serving, queues local generation commits, retries publication, and exposes the last complete generation age and outage duration; the configurable escalation threshold is only emitted for the future Observability plugin. Large Git blobs over the current 100 MiB guard cannot be pushed and require an LFS/object-store or splitting decision rather than silent omission.

### Activation sequence and legacy preservation

New writer activation is strictly: ownership verification → fetch the configured remote and retain any unpublished local generations → reconcile divergent histories by the fresher complete generation → start Hindsight in closed maintenance mode on a fresh isolated instance → import/restore → verify composition and counts → open gateway → allow export/push. If a local unpublished generation wins, its full snapshot is published after readiness as a new commit whose parent is the current remote head, never by Git rebase or force; if remote wins, local work remains quarantined. If the remote or required generation is unavailable, memory waits and never starts empty.

First initialization of a configured cluster is a separate explicit owner-authorized bootstrap on a chosen writer: it starts a fresh instance, creates and publishes the first complete verified generation, and only then opens memory. Failover, emergency ownership, or an ordinary restart MUST NOT bootstrap an empty repository; if the repository already has a valid generation, bootstrap restores it. A standalone PC without Remote Agents runs locally without requiring a Git remote. Manual restore remains a fallback for operator recovery.

Legacy `~/.hindsight`, `~/.pg0`, and existing machine-local config are preserved and never deleted. Migration makes a verified backup before runtime changes, disables legacy logon start, and uses isolated new instance data. Existing banks on other PCs are not auto-merged; the shared repository is chosen/initialized explicitly. The runtime, settings/secrets, and repository setup are prepared before a PC reports capability readiness.

## Risks / Trade-offs

- [Two-voter symmetric partition allows two emergency owners] → Expose state, document it, resolve memory by newest generation plus automatic new-document merge, keep losing snapshot, and require Telegram journal reconciliation; strict single-owner safety needs an external arbiter, which is out of scope.
- [Returning node cannot know a new leader while still partitioned] → It checks when connectivity exists and yields before serving/polling; during isolation it cannot distinguish partition from failure.
- [Telegram two Hubs contend for `getUpdates`] → Backoff on 409, durable offsets/outbox, reconciliation, explicit status; duplicate/lost updates remain possible under partition.
- [Five-minute backup target is not a strict RPO] → Publish every five minutes and expose last complete remote generation age; outage duration grows without fixed bound. Only the last published generation is promised; unpushed local changes can be lost with the PC.
- [Full backup growth and Git limits] → Keep history/attachments but verify generation, retain previous generations, detect oversized blobs and fail publication explicitly; plan LFS/object-store or splitting if needed.
- [Clock skew affects logical freshness] → Require time synchronization/tolerance, use lineage first and deterministic tie-break; report deterministic priority limitation on skew.
- [Automatic merge may omit unique edits in conflicting documents] → Winner keeps conflicts automatically, loser archive retains the full alternative; no manual queue and no data destruction.
- [Secrets are delivered to every trusted node and can be copied] → Local protected store, no Raft/Git/log exposure, revision acknowledgements only, rotate on revocation, refuse non-exportable credentials; DSH local store is not at-rest encrypted.
- [A credential is briefly present in the browser renderer while being entered] → Masked write-only fields, no response/log/storage echo, clear after save or close, Host-side storage only; the accepted DSH boundary remains an owner-only, non-encrypted local credential file.
- [Runtime dependency or Hindsight schema update can break startup] → Stage/test candidates, keep previous generation, back up data before schema migration, rollback both, health/backoff supervision, foreign listener protection.
- [Undiscovered version compatibility] → Verify the chosen latest stable embed/API pair with a live Windows smoke test before release; transfer completeness must be round-trip tested against the real server.
- [Existing Hindsight data on multiple PCs] → Preserve old data; require explicit initial repository and optional manual import/merge; never auto-merge independent banks.

## Migration Plan

1. Add runtime manager, effective config generator, loopback gateway, supervisor, and runtime tests with local fakes and a real Hindsight smoke check.
2. Add Remote Agents cluster plugin service, replicated settings, secret delivery, capability metadata, and the shared capability-failover policy/tests.
3. Add snapshot metadata, immutable Git generation publication, full backup scope, restore-before-serving flow, automatic unique-document merge, local mirrors, and exporter conflict handling.
4. Add the Hindsight client Settings section, Host workflow routes, schema/draft/owner validation, status cards, three-step wizard, write-only credential handoff and recovery actions with component/route tests.
5. Apply the same failover/return policy and durable emergency journal to Telegram Bridge with tests for one/two/three voters and reload/partition cases.
6. Update Hindsight plugin defaults, row docs/locales, dependency inventory, setup generation, and installer cleanup; remove legacy Hindsight phase, `setup-hindsight.ps1`, and logon-task creation while preserving old data.
7. Run targeted tests, changed-module gate, generated-file checks, and Windows owner acceptance on single-, two-, and three-PC setups using a test remote repository supplied by the owner.

Rollback: disable the Hindsight row or return the cluster to a previous release while keeping old databases and Git generations. Never delete legacy Hindsight directories or rewrite Git history; restore the last valid generation or runtime generation instead. Secrets and repository configuration stay outside tracked files and can be rotated independently.

## Open Questions

- Deferrable: Git LFS or an object-store adapter for attachments above the current Git blob limit; until then oversized publication is explicit and blocked, never silently dropped.
- Deferrable: the future Observability plugin's escalation channel and thresholds consumer; this change emits status/events and configurable outage duration only.
