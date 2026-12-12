# Design

## Measurement that drives the change

Measured on this workspace with the shipped `packages/plugin-worktrees/lib/git.js` and its real
`defaultGitRunner`: 213 linked checkouts, `readRepository` finished in **142.9 s**, git wall time
**338.2 s**, with 852 × `ls-files -v -z` (four per checkout), 426 × `ls-files -s -z`, 426 ×
`ls-tree -r -d`, 426 × `ls-files --others --ignored`, 213 × `status`, 213 × `log -1`, and about 135 ×
`merge-base --is-ancestor`. The nested-checkout walk ran twice per checkout: 0.1–0.6 s on an ordinary
checkout, 1.5–2.9 s on one with `node_modules`, where it stops at its 2000-directory cap.

Four workers cut the wall time from ~480 s to 143 s. The remaining cost is structural: every checkout
pays the delete proof, and `/diff` and `/remove` pay it for every checkout before reading the one the
owner asked about.

## Measured on this machine

Measured with the built `packages/plugin-worktrees/lib/**` and the real `defaultGitRunner`, from this
change's worktree of the repository, with the same probe for every run: one cold list against an empty
cache, two warm lists while the deep refresh runs, one complete candidate read for each named checkout,
the detail route, and the deep refresh run to completion. The host is a shared four-core Windows
machine; the external load (Defender, browser, other agent sessions) stayed high, and the load column is
the mean/min/max of one-second total-CPU samples taken during the run.

| Reading (registered checkouts)                                     | 2026-12-07 (saturated) | 2026-12-09 before      | 2026-12-09 after       | Target   |
| ------------------------------------------------------------------ | ---------------------- | ---------------------- | ---------------------- | -------- |
| Rows / CPU load (avg / min / max)                                  | 228 / 50-100%          | 238 / 99.8% (83, 100)  | 239 / 96.4% (48, 100)  | quiet    |
| Median `git rev-parse --git-dir` (one command)                     | 20-50 ms idle          | 181 ms                 | 73 ms                  | —        |
| Cold list (one inline display read, `state: cold`)                 | 50.5 s                 | 109.8 s                | 40.0 s                 | ≤ 10 s   |
| Warm list (stored display snapshot, deep refresh running)          | 1.51 s                 | 4.80 / 3.69 s          | 1.06 / 0.92 s          | ≤ 250 ms |
| Candidate read, lean checkout (`wt-audit-backfill`, complete read) | 81.5 s                 | 43.5 s                 | 13.1 s                 | ≤ 3 s    |
| Candidate read, capped nested scan (`dsh-studio-lane-1`)           | 114.9 s                | 52.7 s                 | 15.7 s                 | ≤ 3 s    |
| Deep refresh                                                       | 1 772 s; 228/228 deep  | 829.6 s; 238/238 deep  | 461.9 s; 239/239 deep  | finishes |

The raw wall time improved 2.7× cold, 4.5× warm, and 3.3× per candidate read, and the deep refresh
still finished. The after window was also about 2.5× faster on a trivial Git command, so part of that
gain is the window; the structural part shows in the command counts and the per-row split:

- Cold: the display read runs eight workers (the deep read keeps four), starts `status` alongside
  creation, commit time, and ancestry instead of after them, and skips the ancestry command when the
  checkout is already at the base commit. The command count is nearly unchanged (755 before, 757
  after with one more checkout), but the 239 `status` reads, 267 `log` calls (one commit time per row
  plus the unmerged lists), and 237 `merge-base` calls now overlap per row instead of serializing.
- Warm: the live-agent counter reuses a clearance while the running set is unchanged. The warm
  request issued 6 Git commands before and 3 after (one `worktree list` plus two `rev-parse`), and
  4.80 s / 3.69 s became 1.06 s / 0.92 s.
- Candidate: one fresh registration listing now supplies the repository identity proof too, and the
  candidate's canonical paths are reused across the registration reads. The read issued 36 Git
  commands before and 35 after, but its non-Git wall time fell from about 25 s to about 5 s (the
  before run canonicalized every checkout path four times); 43.5 s / 52.7 s became 13.1 s / 15.7 s.

The absolute targets were not met in either 2026-12-09 run because the host never provided a quiet
window. At 62% external CPU a bare `git worktree list` for these checkouts took 467-526 ms and one
`rev-parse` 91-106 ms, so the warm request's required fresh registration proof alone is about 0.8 s;
the cold and candidate paths are dominated by per-command latency (a `status` averaged 1.0 s in the
after cold read, against the 20-50 ms idle figure used above). The deep refresh took 829.6 s before
and 461.9 s after on the unchanged full read, which measures the window, not the change. The design's
note stands: these timings must be accepted on a quiet machine; on this host the load alone is the
remaining gap.

The 2026-12-11 re-measurement on the shipped `lib/**` with the real `defaultGitRunner` (267-268
registered checkouts) confirms the host-bound gap: mean CPU 95.6% (min 63.5%, max 100%), cold list
68.8 s, warm lists 1.398 s / 1.635 s, candidate reads 20.5 s (`wt-audit-backfill`) and 35.5 s
(`dsh-studio-lane-1`), the deep refresh finished in 497.6 s with 268/268 rows `deep: true`. The
control latency was 154-291 ms for one `git rev-parse` (2-4x the 73 ms after-window reference) and
584-718 ms for `git worktree list`, so the absolute targets remain unproven here; the deep-refresh
target (it finishes) was met.

## Decision 1 — Two read depths instead of one

The depth travels inside the existing options object (`readDepth?: 'display' | 'full'` on `GitOptions`
and the read entry points, default `full`). It MUST NOT become a positional argument: `readWorktree`'s
fifth parameter is `inventorySlot`, which holds a timed-out runner's slot, and relocating it would
change a tested safety behavior.

- `display`: creation time, branch commit time, `merge-base` plus `log` for the unmerged commits,
  `status --untracked-files=all`, and the changed-path modification times.
- `full`: today's read, unchanged, including the flagged-file passes, the submodule listings, the
  ignored listing, and the nested-checkout walk.

`WorktreeFacts.deep: boolean` records which depth produced the facts. A display fact set reports the
deep fields as unknown rather than as "complete and empty": `flagged: []` with `flaggedComplete: false`
would make `unsafeReason` refuse every row, and an empty ignored list without a read would call a dirty
row clean. The field is therefore explicit and `planWorktree` reads it.

Rejected: collapsing the four `ls-files -v` passes into one. It saves roughly a quarter of one deep read
and leaves the paint at minutes.

Rejected: paginating the row list. The host would still read every checkout for the hero and overview
counts, and a partial inventory is a worse product than a stale one.

## Decision 2 — Two snapshots per workspace, stale-while-revalidate

`InventoryCache` keeps, per workspace: a display snapshot and a deep snapshot, each with the instant it
was produced, plus one in-flight refresh per kind. **A missing snapshot counts as stale.** The first
list request of a Host lifetime therefore performs the display read inline, stores it, and starts the
first deep refresh immediately; `deepAt` stays `null` until that refresh lands. The deep refresh takes
its own fresh registration read and re-proves the repository identity before reading any facts, so the
old path of a moved checkout is never walked; a snapshot whose repository identity changed is discarded
instead of merged. The deep refresh also matches the display snapshot's paths against that fresh
registration: a path it no longer lists is a vanished subtree, excluded exactly like a prunable
registration. A checkout that contains such a subtree is not read at all — a full read could enter it
through a scan the exclusion does not cover — so its row keeps `deep: false` and the display facts.
The refresh captures the request's display paths before its first await and reconciles them with any
newer display snapshot it finds after the identity check, so a display refresh that publishes the new
registration mid-flight cannot unlearn the old path. A list replacement also keeps the paths it drops
as tombstones in the repository cache record, so a size walk or deep refresh that starts after the
snapshot that named them is gone still excludes their old directories. A list reset (a successful
removal clears the snapshot before the next load) moves the cleared snapshot's paths into the same
tombstone set, so the reset cannot forget a moved checkout either. A manual sweep resets through the
same path. Reconciling every retained repository's registration also saves the paths it no longer
lists, comparing the fresh list with both its last-read target paths and its saved display snapshot
(the snapshot can be the only record of a checkout registered after the target was enrolled), so a
cross-repository move is closed before that repository's next list: the parent's size walk and its
background deep read both apply every saved repository's tombstones. A repository enrolled without a
panel read still gets its cache record, so reconciling its registration saves vanished paths there too.
The deep refresh reconciles every retained repository's registration before its walk instead of reusing
only the tombstones stored so far, so a cross-repository move is closed even when the next request is
the parent's list. The reconciliation compares the fresh list against the union of every saved record —
the target's last read, the display snapshot, the last size-verified list, and the deep snapshot — so a
path known in only one of them is still excluded. A failed registration read temporarily excludes that
whole last-known set, and a later successful read clears the tombstone of every path it re-confirms as a
working tree. A changed reconciliation marks the size measurements whose walk bounds moved, and only
those roots are re-measured; the bounds key is a sorted, de-duplicated set of normalized excluded paths,
and a late result is validated against its per-root bounds before it is written, so it never enters the cache. Every refreshed 409 confirmation, its nested detail included, rechecks the live-agent count after its last read, and a detached display row keeps the detached status with `deep: false`; an id-addressed size request keeps the listing from its own identity check, and a deep read drops an exclusion only on a confirmed absence (ENOENT), never on a read error. Before publishing a deep snapshot, the read saves every identity-check path the final registration no longer has as vanished, and a registration update invalidates the walk-bounds version of each vanished root so a queued walk skips it and can never write it. The identity check keeps
its own listing: a size walk compares it (and the reconciliation's paths) with the final registration
before the walk, and the deep read receives those earlier versions too, so a tree any of them named
stays excluded. Prunable paths are stored in the repository record before the deep snapshot filters UI
rows, so they stay excluded from both walks and hidden from `/list` and `/overview` until a newer
registration lists the tree as a working tree again. A display snapshot never clears a tombstone: a
neighbor display read started before the move cannot reopen the old directory, and a confirmed exclusion
stays in place for the rest of the request until its walk finishes. The background deep read saves a path
first marked prunable in its full result before the UI filter drops the row, and its exclusions keep a
live nested checkout confirmed by another repository's registration (so the parent keeps its deep
facts) while a physically absent old path no longer blocks the parent's full read.

A request answers from the newest snapshot. When the snapshot is older than its interval (display 30 s,
deep 5 min, missing = stale) the request also starts one background refresh and returns at once.
Concurrent requests share the in-flight refresh. A failed refresh keeps the previous snapshot and its
instant, logs the cause, and changes no response code.

Rejected: a disk cache. It only helps a Host restart, and it would persist checkout facts the new Host
cannot vouch for.

Rejected: a client-side cache. The first request would still pay the full read, and two tabs would
disagree.

## Decision 3 — The list is advisory, the removal is authoritative

`/list` and `/overview` read the cache. The removal routes stop planning the whole repository:

- `/diff`, `/detail`, and `/remove` verify the requested path against a **fresh registration read**
  (`git worktree list --porcelain` plus the common-directory identity, about 155 ms for 213 checkouts),
  then read **that one candidate completely** — status, flagged files, submodules, ignored files, nested
  checkouts, fingerprint. They MUST NOT read a neighbor's facts. A registration that turns prunable at
  the final registration read is refused before any file read at its old path, and a turn that starts
  during the fingerprint hashing withholds the confirmation.
- The sweep keeps its full repository read: it plans every row and was always a background job.

This is the fresh inventory the delete re-validation requirement demands: registration plus repository
identity for membership, a complete candidate read for the decision. A cached row can therefore only be
a wrong hint, and the confirmation, fingerprint, and protection rules are untouched.

Repeated candidate reads stay: a safe removal re-reads its own candidate before each step, as today.
The rule is one *distinct* checkout per removal, never one call per request.

`/list` and `/overview` merge the newest deep facts onto **one registration version**: a checkout the
deep snapshot does not cover is shown with `deep: false`, so both surfaces see the same set even when a
registration changed during a refresh. A deep row that carries no deep facts (a skipped parent read)
never replaces the display row it does not cover, and a prunable registration is never published — not
even by a cold response that has only the display snapshot. A deep row measured against another base is
never merged: its ancestry would claim a result the displayed base never had. When the display snapshot
is newer than the deep one, its status inventory is overlaid on the deep row, so a stale deep read
cannot hide an edit the display refresh already detected. Classification applies the same precedence on
both surfaces — a known
permanent protection, an unknown base, or a live turn first, then the review category for a row without
deep facts.

The panel resolves a row without deep facts through that same candidate read. When the read proves the
row safe, the deletion proceeds without a confirmation; when it proves the row unsafe, the route returns
the confirmation payload and the preview shows the loss.

## Decision 4 — No native scanner

The measured split is roughly half git process spawns and half directory walks. A Rust walker would cut
the second half and buy nothing on the first, and it would add a per-platform binary to a portable
bundle that forbids install-time scripts. Not worth it.

## Data flow

```text
Client -> /list        -> cache hit (<= 250 ms), state cold|fresh|refreshing
cache  -> readRepository(display)  -> first inline read, then background
cache  -> readRepository(full)     -> background deep refresh, first one at cold
Client -> /diff, /remove           -> registration read + full read of one candidate
Client -> /sizes                   -> cached display paths, verified against a fresh registration list
```

## Risk posture

- Deployment: one local Host per profile, single user, no network surface added. The routes keep their
  existing session/workspace authentication.
- Filesystem boundary: the cache stores paths and Git facts only, never file content. `/sizes` walks
  only paths that a fresh `git worktree list` still registers for the requested repository; a stale
  path is dropped before the walk, and the old path of a moved checkout — nested inside a checkout that
  is still measured included — is excluded from the parent measurement. The roots and exclusions come
  from the last verified registration read immediately before the walk, and the identity proof shares
  that one Git listing: a move the proof sees is also in the roots. Every final-registration path is
  excluded from the parent walk, so a checkout that moved into it between the reads is not counted
  twice, and the final listing's prunable paths are always excluded so a leftover directory first
  marked prunable is never opened. A list replacement, a reset after another removal, and a manual
  sweep reset keep their dropped paths in the cache record; reconciling every retained repository's
  registration also saves the paths it no longer lists, creating the record even for an enrolled
  repository whose list was never opened. The parent's size walk excludes every saved repository's
  tombstones, and its background deep read reconciles the other registrations before its walk and
  excludes them too, so neither a path that disappears between the request's reads, one the current
  snapshot no longer names, nor another repository's moved checkout is measured or descended into. The
  size walk also records its last verified registration list, so a path that vanishes before any
  snapshot or reconciliation names it stays excluded from later measurements; reconciliation compares
  the fresh registration against every saved record, keeps the `prunable` flag, temporarily excludes a
  failed read's whole last-known set, and re-measures only the roots whose walk bounds moved. The deep
  refresh excludes the same paths from its walks,
  and a checkout containing one is not read at all and keeps `deep: false`. `measureCheckout` keeps its
  own no-symlink, single-owner rules.
- Isolation: size measurements are cached per repository common directory, so a pathname another
  repository measured neither serves nor retires them.
- Data loss: the only loss path in this plugin is `git worktree remove`. No removal decision reads the
  cache; every one re-reads its candidate completely and re-applies every protection. A stale snapshot
  can show a row that is gone or dirty; the removal refuses it.
- Leak: a cached payload is the same payload the panel returned before, narrowed (no extra files or
  contents), so caching widens no reader.
- Review threshold: a stale display hint is an accepted P1; acting on one is P0, and the design forbids
  it structurally.

## Risks and limits

- A stale snapshot can name a checkout that is already gone; the removal refuses it and the next refresh
  fixes the list.
- The first open of a Host lifetime still pays one display read: about 10 s at 213 checkouts.
- Safe counts are empty until the first deep refresh completes; a row that is actually safe is shown as
  needing review in the meantime, never the other way round.
- The overview counts a row without deep facts in the same review category as the list, so the two
  surfaces agree at every cache state.
- Memory: two fact sets per known workspace, a few KB per checkout. The cache is per Host lifetime and
  is cleared when a workspace's repository identity changes.
- The 2000-directory cap keeps 97 checkouts permanently unremovable; see `issues.md`.

## Tests

- `git.test.ts`: a display read issues no `ls-files -v`, `ls-files -s`, `ls-tree`, `ls-files --others
  --ignored`, and no nested walk; a full read still issues each; the timed-out slot retention test stays
  green with the depth in the options object; a full read excludes a snapshot path the fresh
  registration no longer lists and opens no directory there; a display read runs wider than the full
  default and proves a checkout at the base commit without an ancestry command; a candidate read takes
  one registration listing for its identity proof.
- `host-index.test.ts` (live-agent counter): a clearance is reused while the running set is unchanged, a
  cleared session that moves into the workspace counts again, and a new session invalidates the set.
- `policy.test.ts`: a display fact set never yields `safe` or `eligible`; every protection the display
  read can still prove still refuses.
- `host-index.test.ts`: with a controlled clock, a warm request returns without a read, a cold request
  starts the first deep refresh, concurrent requests share it, and a failed refresh keeps the snapshot;
  a cold response hides a prunable registration; a display-detected edit survives an older deep row.
- `routes.test.ts`: the list payload carries `cache` and `deep`; two list calls run one inventory read;
  `/diff` and `/remove` read one candidate and no neighbor; `/sizes` runs no inventory read and drops a
  path the fresh registration no longer lists; a moved checkout nested inside a measured checkout yields
  zero `opendir` calls at its old path during the size scan and the deep refresh, and the parent row
  stays `deep: false`, including when both snapshots refresh together and the display refresh lands
  during the deep identity check, when only the list snapshot refreshed earlier and no snapshot still
  names the old path, and when another removal's reset cleared the list snapshot; a candidate that
  becomes prunable at its final registration read is refused with no later command in its old
  directory; a turn that starts during the fingerprint withholds the confirmation; the size walk takes
  its roots from the same final listing as the identity proof, so a move visible exactly at that check
  is neither measured nor opened, a checkout moved into the parent between the reads is excluded from
  the parent walk, a directory the final listing marks prunable is never opened, another repository's
  vanished checkout nested in the parent is excluded by the size walk before that repository's next
  list and by the parent's deep read after it, another repository's checkout that only its display
  snapshot records is remembered when its registration is reconciled, an enrolled repository whose list
  was never opened still records its moved checkout, the parent's deep read reconciles the other
  repositories before its walk, and a manual sweep resets the list without losing the moved checkout's
  old path; the size walk remembers its last verified list across two measurements for a registered and
  a prunable path, a background registration change drops the stale measurement, and another
  repository's prunable or unreadable registration is excluded from the parent deep read; a path known
  only by the last verified size list, only by the deep snapshot, or only by the display snapshot under
  a failed registration read is excluded by the other scanner, a stored measurement is re-measured only
  when its walk bounds moved, and a deep row measured against another base is not merged; a tree named
  only by the request's identity check stays out of the size walk and the deep read (containing tree
  `deep: false`), and a prunable-only record stays excluded and hidden until a newer registration
  re-confirms the tree; a stale neighbor display read cannot clear a confirmed exclusion.
- `sizes.test.ts`: two repositories do not serve or retire each other's measurement for one pathname.
- `overview.test.ts`: a row without deep facts appears in the review category on the overview and in the
  list buckets.
- `client.test.ts` / `pane.test.ts`: a `deep: false` row lands in the review bucket, is selectable, is
  never preselected, and a candidate read that proves it safe removes it instead of deselecting it.
