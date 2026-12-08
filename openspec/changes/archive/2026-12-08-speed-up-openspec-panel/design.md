# Design

## Context

Measured on this workspace (133 archived changes, 222 delta specs, 33 capabilities) by calling the
plugin's own host functions: `/changes` 1.5 s, `/specs` 1.2 s, one change tab 2.9 s, one capability
tab 3.0 s. A single `openspec` command costs 0.9-1.8 s; the CLI boot alone is 0.17 s. The plugin's
own filesystem work (git log 0.15 s, the archive walk 0.11 s, 134 row facts about 0.4 s) is the
minority of every view.

## Decisions

### D1: A bounded host snapshot per workspace, not a filesystem rewrite

The route handler keeps the last successful response per workspace view. The key is the workspace
plus the view kind plus the discriminator the route already uses: `archived` for a change detail,
the capability id for a capability detail. A request younger than `SNAPSHOT_TTL_MS` (5 s) without
`fresh=1` returns the stored value; a concurrent request awaits the stored promise; `fresh=1` reads
from disk and the CLI and replaces the entry.

The store is bounded: at most `SNAPSHOT_MAX_ENTRIES` (32) entries per workspace, oldest read first
out, and every entry expires by the window even when it is never read again. A completed archive
drops every entry of that workspace; a failed read is never stored.

The filesystem alternative measured 0.1-0.3 s but changes the documented source of truth
(`openspec list`), loses custom-schema fidelity, and contradicts the "Counts match the CLI"
scenario. It stays out of scope.

### D2: The client paints its last snapshot

A module-level map in `src/client/panel.ts`, keyed by the request identity without any freshness
parameter: session, view, item name, and the `archived` flag. The map is written on every successful
read, including a `fresh=1` one, so the newest result is what a later open paints. A seeded `useRead`
renders the previous rows with the refreshing flag and still runs the request. The seed dies with
the page load.

### D3: Freshness follows the trigger, not the caller

- Snapshot allowed: the mount read and a segment return.
- Forced fresh (`fresh=1`): the first observation reconcile, a later watched file change, the native
  refresh, the hidden-to-visible read, the post-archive read, the review-settled read, and Retry.

The first reconcile is fresh because the panel may have read before the observer's baseline: the
existing `re-reads when the file changes before its first observation` scenario proves a version can
change between the read and the first report. Only a later file change and the mount read reuse the
snapshot.

### D4: Independent CLI calls run together, after the identity checks

`readWorkspaceChange` keeps its order of trust: the name is validated, the row must appear in the
CLI's family list, and the change directory must resolve inside the root. Only then do
`show --json --type change` and `status --change` start together with the remaining reads, so a
request name never reaches the CLI before its membership check. A missing row still wins with the
current 400.

`readWorkspaceCapability` keeps the same order: the id must appear in the inventory and resolve
inside the specs root before `show --json --type spec` runs.

The existing fallbacks do not change: a failed `status` read falls back to `tasks.md`, while a
failed `show` read still fails the request as it does today.

### D5: The change-detail family is part of the key

Active and archived cards share one route and are distinguished by `archived=1`, so the flag is part
of the snapshot key. Two changes with the same name never share a stored body.

## Risks

- A painted snapshot can be one request behind. The paint is flagged as refreshing and a fresh read
  always follows it.
- A watch-triggered read and the first reconcile are always fresh, so a file change is never hidden
  by the window.
- The snapshot lives in process memory: a host reload starts cold and the first open costs one read.
- The window and the entry bound are code constants beside the readers, not a profile option.

## Risk posture

- Trust boundary: the HTTP request supplies a session id and at most an item name. The workspace
  comes from the live session; the name is a validated CLI-reported identifier that must resolve
  inside the workspace's own OpenSpec root. The snapshot never widens that boundary: it stores only
  responses a fresh read already produced under the same checks.
- Read scope: `openspec/` under the session workspace, nothing outside it, no store traversal.
- Disclosure: a stored body is served only to the session that produced it, in the same host process.
- Defect severity: a P0 is a response about another workspace, a path outside the root, or a body
  served without the membership check. The defects this section lists as risks are P1 hardening.

## Envelope and severity contract

- One workspace, one host process, one panel tab per session, the CLI bounded by its current timeout.
- Not claimed: snapshot coherence across two host processes or two windows, a durable cache, and any
  change to the CLI itself.
- A defect that makes the panel show wrong rows permanently or hides a file change is blocking. A
  snapshot that is one request behind is the designed behaviour, not a defect.

## Visual contract

No mockup: this change alters no control, layout, or colour. The only visible difference is that a
previous paint appears with the existing refreshing indicator instead of the shimmer line.
