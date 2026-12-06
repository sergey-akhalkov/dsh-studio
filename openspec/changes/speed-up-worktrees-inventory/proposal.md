# Proposal

## Why

The Worktrees panel does not open on a repository with many linked checkouts. Measured on this
workspace with the shipped `lib/git.js`: 213 checkouts, one list read costs **143 s**, and the host
issues about **2 700 git processes** for it — per checkout four `ls-files -v`, two `ls-files -s`, two
`ls-tree -r -d`, two `ls-files --others --ignored`, one `status`, one `log -1`, one `merge-base`, and
two bounded nested-checkout walks. Nothing is cached, so every panel open, every `Refresh`, every
`All workspaces` read and every `Sizes` read repeat the cost. The tab shows `Loading…` for minutes.

The deep reads exist to prove a checkout is safe to delete: the repeated passes close write races
before `git worktree remove`. They are pointless for drawing a row.

## What Changes

- Split the inventory read into a **display** read and a **full** read. The display read covers
  registration, creation time, branch commit time, ancestry and unmerged commits, `status`, and
  changed-path activity. The full read keeps every safety read and stays the default.
- Add a per-workspace inventory cache in the Host with two snapshots, a **display** snapshot and a
  **deep** snapshot, and stale-while-revalidate semantics: a request answers from the newest snapshot
  and starts one background refresh when it is older than its interval (display 30 s, deep 5 min).
- `/list` and `/overview` answer from the cache; `/sizes` reuses the cached display inventory instead
  of repeating an inventory read.
- Mark rows that have no deep facts: `deep: false`, never `safe`, `eligible`, or `confirmable`, and a
  reason that names the deferred deep read. The panel shows such a row in its review bucket, selectable
  and never preselected.
- Keep every removal path authoritative: `/detail`, `/diff`, and `/remove` verify the path against a
  fresh registration read plus the repository identity and then read **one** candidate completely; the
  sweep keeps its full plan. A stale row can only be a wrong hint.
- Report the cache state in the list payload (`cold`, `fresh`, `refreshing`) with the display and deep
  snapshot instants, and record the two deferred problems (the 2000-directory cap, the size scan on the
  open path) in the change's `issues.md`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `worktree-cleanup`: adds cached inventory reads and deferred deep reads; the list row carries a
  deep-facts flag and the panel's cleanup preview resolves a row before it can be removed. The removal
  policy, protections, fingerprinting, sweep schedule, and report store do not change.

## Impact

- Plugin code: `packages/plugin-worktrees/src/host/{git.ts,policy.ts,index.ts,routes.ts,sizes.ts}`
  and `src/client/{panel.ts,index.tsx}`, tests, and the built `lib/**`.
- Behavior: the panel opens from the last snapshot, the first open of a Host lifetime costs one
  display read (about 10 s at 213 checkouts instead of 143 s), and the safe/review/in-use buckets are
  exact only after the first deep refresh.
- Docs: `docs/plugins.md` and `docs/DETAIL.md` describe the read split and the cache.
- No new dependency, no native binary, no install script, no configuration key.
- Not in scope: the 2000-directory cap that makes 97 checkouts permanently unremovable (its own
  issue), pagination, virtualization, and moving the size scan off the panel-open path.
