# Design

## Context

The Host currently groups snapshots by workspace but includes the session ID in each response key. It retains up to 32 successful responses per workspace for five seconds. `fresh=1` bypasses both a completed response and a read already in flight. The client also keys its last successful paint by session. Consequently, two sessions in the same directory can wait for identical work.

The Windows workspace used for the baseline had 5 active changes, 154 archived changes, 35 accepted specs and 2,694 files under `openspec/changes/archive`.

| Operation | Measured elapsed time |
| --- | ---: |
| `openspec --version` | 595 ms |
| `openspec list --json` | 2,074 ms |
| `openspec list --all --json` | 7,655 / 7,918 / 8,010 ms |
| `openspec list --specs --json` | 1,981 / 2,294 ms |
| `openspec show <name> --json --type change` with a proposal present | 1,960 ms |
| `openspec status --change <name> --json` | 1,845 ms |
| `git log -n 300 --name-only --relative -- openspec/specs openspec/changes` | 588 ms cold / 472 ms warm |
| `node --version` | 181 ms |

The current Changes read starts both inventory commands, waits for Git, then enriches active and archived rows. The detail read repeats the archive-inclusive membership check before starting its independent reads. The estimated path through membership and `show` is 9.6–10 seconds. These are command timings and a path estimate. End-to-end panel latency and delivery of native directory events on the supported Host still need measurement.

## Goals / Non-Goals

**Goals**

- On the baseline-sized workspace, target p95 of at most 250 ms from opening a warm second session to useful rows, and 3.5 s from a cold open to active rows. Include workspace confirmation in the warm measurement.
- Target p95 of at most 1 s from saving a known file to its new text on screen, and 3.5 s from saving a task file to CLI-confirmed task counts.
- Make the unit of reuse match the underlying data. A list and a detail can share membership or progress while still loading different artifacts.

**Non-Goals**

- The CLI remains authoritative for names, status and task progress. Parsing Markdown checkboxes does not establish exact progress or archive eligibility.
- Session navigation, tab addresses, actions and subscriptions remain session-owned. Snapshot storage is in memory. This change introduces no persistent cache, plugin-owned watcher, idle list polling or recursive observation of archive files.

## Decisions

### 1. Share authorized workspace data and version each read

Keep panel requests on `connection.fetch` under `/api`. For every request, resolve the live session, confirm its current workspace and validate its local OpenSpec root before consulting shared data. Key file and CLI results by canonical workspace, kind of data, applicable active/archive family, and item name where applicable. A Host-issued workspace identity lets the client find a page-memory snapshot only after the current connection confirms the binding. A client-supplied path or remembered tab address cannot establish it.

Start by sharing successful `readWorkspaceChangeRows` results between the list and detail readers. Keep the existing response shape for this step. Coalesce concurrent reads of the same version and bound retained entries. Store successes only. A successful snapshot may remain available for display beyond five seconds. Using its names to resolve a path requires current family membership and the existing containment checks.

A write advances the version of each affected data set. Readers can join work started for that version. A second write during the read requires another reconciliation. An obsolete completion can neither populate the Host cache nor replace newer content or errors on the client. A second session observing the same save must not cause another CLI run once that version is already being read.

A longer TTL alone would still duplicate reads across sessions and could hide writes. An unconditional `fresh=1` bypass after every event has the opposite problem: it repeats work even when a suitable post-event read is running.

A forced check with no displayed version — manual Refresh, Retry, a picker check, or a return after lost observation — advances the workspace version unconditionally and drops retained derived reads. A request carrying an older displayed version instead joins the current version's post-write read. Save-triggered reloads add an opaque observation token built from the sorted live provider versions and deterministic opaque identifiers derived from the workspace-relative file paths that triggered the client batch; the token carries no file path. Both sessions of one workspace derive the same identifiers, so an unseen token advances the version even while an earlier read runs, while the same token reported by another session joins that current post-write read. This distinguishes a second save from a duplicate notification of the first save without trusting client paths or file contents.

### 2. Split the active list, counts and archive cards

On a cold Changes open, run `openspec list --json` once. Use its active names, status and task counts, and read file facts only for those rows. Active cards have no commit fact. Render them without a Git history read, archive walk or Specs request on their critical path. Keep the picker's active-only `changes` array and existing status semantics.

Use current Specs and Archive totals immediately when available. Otherwise show `…`, paint the active result, then request the missing totals without requiring a segment switch. A confirmed zero renders as `0`. The archive read uses `list --all --json` and selects only archived rows. Its count needs no card enrichment. Load full archive cards when Archive opens. If Changes is empty, enrich only the three most recent archived changes needed for that view, or all available if fewer exist. A remembered segment loads directly.

Running both inventory commands in parallel still makes the first paint wait for the slowest command. Separating the reads also lets an Archive or Specs failure leave the active list usable.

### 3. Validate a detail once and load what the user opened

Use the current CLI inventory for the requested family, then check that the resolved item and artifact paths stay inside the canonical root. A direct active link with no current membership reads `list --json`. A direct archived link reads `list --all --json` and checks its archived family. An active item of the same name cannot authorize an archived path, or vice versa.

Render the header and requested artifact as soon as their inputs are ready. Load `show --type change` when structured active deltas are needed and `status --change` when task-file discovery is needed, including schema-defined task paths. Reuse each result until its inputs change. Independent reads may overlap. Git provenance, an unselected artifact and an unrelated CLI result must not delay available text.

Known-file text uses the last Host-confirmed membership only for a name that membership already reported and only on a forced save refresh; containment checks still run and a new directory name always waits for CLI membership confirmation. The fast header and known-file parts return the header, selected body and task-file text before the separate `progress` part confirms Active CLI counts through the shared active list read. A removed or archived name is revalidated through membership and refused instead of being served from a retained snapshot.

One `list --specs --json` result serves the Specs count, inventory and capability-name validation. Render an accepted spec body before history. Build and reuse the archive producer index when provenance or history is requested. For a spec without `## Purpose`, retain the `show --type spec` overview fallback. Cache successful fallback results by spec version and bound simultaneous fallback calls so opening the inventory cannot start one CLI process per spec at once.

### 4. Reconcile the affected rows and artifacts

Map observed paths to the data they affect. A proposal edit updates its text, row purpose and modification fact. A delta edit updates that delta and the owning row's counts. A task save can publish the new text immediately, followed by one active CLI list shared by the row and detail to confirm status and progress. A burst of saves coalesces the affected items. Other changes' files and archive cards need no reread.

Keep the four-second live-review check separate. When a previously live review settles, perform one debounced change-list read scoped to the affected row's verdict. Reducing the existing 300 ms debounce alone would leave the expensive whole-list read in place.

### 5. Use native observation and close gaps explicitly

Known files use the shipped file provider. `workspaceFiles.changes` has been observed to report immediate directory entries, while the client `file` provider accepts regular files and partitions streams by session and path. Passing a directory to the existing `FileWatch` cannot discover new paths.

Probe on the supported Host `0.3.0-rc.1` (2026-12-14, two visible sessions, throwaway workspace): regular-file resources report `live`, version changes and cross-session delivery (atomic temporary-file replacement and watched-file disappearance both work); directory resources (`openspec/changes`, per-change `specs` directories, `openspec/specs`) report `failed` with no version in both sessions. New change directories, nested delta creation and accepted spec creation therefore required native Refresh (verified in both sessions); directory discovery is not claimed and the documented return/native-Refresh fallback is the verified behavior.

First verify plugin access to the native directory stream and delivery to two sessions, including temporary-file replacement, nested delta creation and external archive moves. With verified support, observe the directory entries needed by the visible view: active change membership, the relevant delta directories and accepted capability membership under `openspec/specs`. Update child subscriptions as entries appear or disappear. An event invalidates membership; the CLI confirms a new change or capability name before a path is built. Both sessions receive the invalidation while each owns its subscriptions.

On return, check the visible data version. Continuous observation and matching versions require no CLI run. After an observation gap, recheck the relevant source, including CLI membership. Reconcile once after subscriptions become ready unless the provider proves continuity from the initial read. Without a usable directory signal, discover structural changes on return or native Refresh. Refresh and Retry always force source verification of the selected view. Release subscriptions when their view is left or unmounted.

Manual Refresh and Retry stay separate from the hidden-to-visible return. The refresh command always forces source verification, while a visible return checks the remembered live versions of every watched address and rechecks only after an observation gap. A schema-defined task file reported by Host `taskFilePaths`/`taskFiles` is added to the open detail's known-file subscriptions. Live-review polling is shared per session between the visible list and any visible change detail, so one timer runs, a settled review triggers one debounced affected-row read, and hiding or unmounting stops the timer.

### 6. Keep paint, failures and mutations consistent

A confirmed session can paint the last successful workspace snapshot with the existing refreshing indicator. After a page reload, the first Host response can supply that snapshot. With no available snapshot, show the selected segment's loading state. On a recoverable background failure, keep the rows, filter, scroll position and file modification time, mark the content as last known, and show the cause and Retry. A first failure gets the full error state. Losing session access or changing root clears the prior content immediately, including any pending response for the old binding.

Keep `/archive` a POST action. Recheck active membership, completion and the existing authorization at execution time. After success, invalidate affected Changes, Archive, Specs and producer history for all sessions in that workspace and reject pre-archive completions. Preserve the existing behavior when the archived address cannot be confirmed.

A lost local root returns a distinct `code: 'root'` marker; the client clears the session binding and every mounted view immediately, while the full error and Retry stay available so creating the root recovers without reopening. A refusal from an older binding generation is discarded before any binding-loss or rebind side effect. An archive invalidation clears an open change's retained parts and rechecks Active membership, so a removed change shows its refusal rather than a stale card and Archive action. Artifact availability follows confirmed `presence`, the Specs label falls back to the confirmed capability count while bodies are deferred, and selecting a present but unloaded artifact starts its own fast artifact read even when peer parts are held or fail.

## Risks / Trade-offs

- **An observation gap can leave an apparently valid name in memory** → separate permission to paint from permission to resolve a path, and revalidate family membership after a gap.
- **A supported Host may expose less directory coverage than expected** → record which operations reach both sessions and retain return/manual verification wherever delivery cannot be established.
- **CLI startup consumes much of the cold and progress budgets** → count actual executor calls and measure user-visible p95 on the baseline-sized workspace. Fast fixture tests establish ordering and call counts only.
- **Independent counts can finish late or fail separately** → reserve `…` for unknown totals, keep successful segments interactive, and offer retry for the failed read using existing panel controls.

## Risk posture

- **Deployment model** — One Host process owns all shared read state. Sessions exchange data only through that process's in-memory `WorkspaceReads` store and page memory, never through browser storage, disk, or another process. A Host restart drops the cache; no persistent state is added.
- **Threat model** — The panel assumes the Host's same-user, session-isolated model. The Host resolves a session id to a live session and workspace; workspace identity is Host-issued (canonical workspace hash) and page memory is keyed by it only after the current connection confirms it. A client-supplied path, item name, or remembered address cannot authorize a read or establish a workspace binding, and an observation token carries only deterministic opaque identifiers and provider version strings, not file paths, contents, or secrets.
- **Data loss** — All new state is in memory (versioned read caches, last confirmed membership for already-known names, last observation tokens, page-memory snapshots). The only mutation remains the existing authorized archive POST; no destructive or new persistent writes are introduced, and root or session loss clears displayed content and bindings.
- **Security exposure** — Cross-session content is shared only after each session confirms the same Host-issued workspace identity. Family membership and root containment are checked before named paths are read, and a previously confirmed membership can authorize only that same reported name while a fresh progress read runs; a new name always waits for CLI confirmation. Archive authorization and completion gates are unchanged.
- **P1 fix budget** — Eight P1 follow-ups from issue #54 plus spec-review gaps S1-S4 are fixed with narrow regression tests and red evidence on the previous code. No new dependency, persistent cache, plugin-owned watcher, idle polling timer, or protocol-breaking route change is added. Directory probe and p95 measurements remain the separate docs/tail work.
