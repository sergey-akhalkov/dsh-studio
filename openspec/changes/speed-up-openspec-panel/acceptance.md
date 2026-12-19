# Acceptance evidence — Lane C code and runtime

This record covers issue #54 P1 items 1–8, spec-review gaps S1–S5, the supported-Host
observation probe (3.1), Windows measurements for 2.8/3.6, and the OpenSpec panel
documentation in `docs/plugins.md` for shared membership/session-local actions (1.5),
partial totals/detail loading/cross-session paint/recovery (2.8 documentation), and
verified directory coverage/fallback with save-to-progress timing (3.6). Task 2.8
remains open because cold open p95 misses its 3.5 s target; generated/shipped output
and the full integration gate (3.7) belong to the tail lane. Runtime probe and
measurements ran on 2026-12-14 in an isolated throwaway `DSH_HOME` and fixture
workspace under the worktree's gitignored `.tmp`; no live or Desktop profile was read
or modified.

## Narrow checks (green)

Run from the lane worktree at `HEAD` with the default Vitest pool:

- `pnpm exec vitest run packages/plugin-openspec/test` — 9 files, 425 tests passed, exit 0.
- `pnpm typecheck` — exit 0.
- `pnpm exec biome check --write` on touched TypeScript/test files — exit 0, only pre-existing warnings/suggested unsafe fixes.

After the post-CLI overlap optimization: `pnpm exec vitest run packages/plugin-openspec/test`
— 9 files, **427 tests passed**, exit 0; `pnpm exec tsc -p packages/plugin-openspec/tsconfig.json --noEmit`
— exit 0. Workspace-wide `pnpm typecheck` currently reports inherited errors in merged files
`packages/plugin-backlog/test/schedule.test.ts` and `packages/plugin-notifications/src/client/engine.ts`,
outside this lane.

No `pnpm check`, `pnpm validate`, `pnpm build` or `pnpm gen` ran in this lane; the generated
`lib/**` and `packages/setup/**` still need the integration tail (3.7).

## Red evidence on the previous code

Method: after each green commit, temporarily restored the previous source files with
`git checkout HEAD~1 -- <source>`, ran the new regression tests, recorded the failure, then
restored `git checkout HEAD -- <source>` and re-ran the suites green.

### Binding/root fixes (`4f6548e`)

```
FAIL panel.test.ts > OpenSpec panel snapshot paint > clears the rows and binding immediately when the workspace loses its root, then retries
AssertionError: expected 'ExploreOutline a change before propos…' not to contain 'add-auth'
Expected: "add-auth"

FAIL panel.test.ts > OpenSpec panel snapshot paint > ignores a late session refusal from a panel connection that was reopened
AssertionError: expected 'ExploreOutline a change before propos…' to contain 'new-change'
Expected: "new-change"
Received: "ExploreOutline a change before proposing it.ProposeWrite a new change proposal.The session is not live in this host.Retry"

FAIL change-list.test.ts > change list route > reports the no-root error when the workspace has no local root
AssertionError: expected { Object (error) } to deeply equal { …(2) }
-   "code": "root",
```

### Forced invalidation, totals/preview, row version, capability version (`bf6acba`)

```
FAIL change-detail.test.ts > openspec read routes > advances the version and drops retained parts on a forced no-version refresh
AssertionError: expected +0 to be 1

FAIL change-detail.test.ts > openspec read routes > spawns a fresh picker list instead of joining a pre-completion read
AssertionError: expected [ …(1) ] to have a length of 2 but got 1

FAIL change-list.test.ts > change list route > drops retained totals and refreshes the archive preview after a forced Changes refresh
AssertionError: expected +0 to be 1

FAIL panel.test.ts > OpenSpec panel snapshot paint > adopts the row check version so a delayed totals reply resolves the Archive counter
AssertionError: expected [ 'Changes 1', 'Specs 0', 'Archive …' ] to deeply equal [ 'Changes 1', 'Specs 0', 'Archive 3' ]

FAIL panel.test.ts > OpenSpec panel capability body > drops deferred requirements and purpose when a forced refresh moves the capability version
AssertionError: the given combination of arguments (undefined and string) is invalid for this assertion. … [MarkdownText] undefined
```

The client-side external-archive refresh test already passed against the old client because its
Host mock returned the new version; the route regression above is the red evidence for that host
cause. The picker URL already omitted a remembered version; the route race test is the red
evidence for the join bug, and `apply-picker.test.ts` guards the fresh reply.

### Present artifacts (`88be7b1`)

```
FAIL panel.test.ts > OpenSpec panel snapshot paint > keeps a present Design available and loads it independently of the held bodies read
AssertionError: expected true to be false
  expect(designOption?.disabled).toBe(false)
```

### Invalidated open change (`1b93edc`)

```
FAIL panel.test.ts > OpenSpec panel snapshot paint > clears a sibling session’s open change after a workspace archive invalidation
AssertionError: expected true to be false
  expect(nodes(second.tree).some((node) => node.type === ChangeView)).toBe(false)
```

### Observation tokens, S1 (`0a852c0`)

```
FAIL change-detail.test.ts > openspec read routes > advances once per new observation token and joins the same save from another session
AssertionError: expected [ FakeChild{ …(6), …(2) }, …(1) ] to have a length of 3 but got 2

FAIL panel.test.ts > OpenSpec panel snapshot paint > sends a new observation token for a second save during a held row verification
AssertionError: expected 'api/plugins/dsh-studio-openspec/chang…' to contain 'observe='
Expected: "observe="
Received: "api/plugins/dsh-studio-openspec/changes?session=s1&row=add-auth&fresh=1&version=1"
```

### Text before CLI progress, schema task file, return checks, detail liveness, S2–S4 (`68e133d`)

```
FAIL change-detail.test.ts > openspec read routes > returns saved task text before CLI progress and shares one active list read
Error: Test timed out in 40000ms.

FAIL panel.test.ts > OpenSpec panel snapshot paint > shows a saved schema task file before CLI progress and refreshes row and detail counts
Error: schema task file watch missing

FAIL panel.test.ts > OpenSpec live observation > skips the source check on a continuous return, rechecks after a gap, and verifies on manual Refresh
AssertionError: expected "vi.fn()" to be called 2 times, but got 3 times

FAIL panel.test.ts > OpenSpec live observation > polls live reviews for a visible detail with the list hidden and refreshes the affected row once
AssertionError: expected +0 to be 1
```

After restoring the current sources, all 425 `plugin-openspec` tests pass.

## Runtime probe 3.1 — native observation on the supported Host

Environment: Windows, supported installed Host `0.3.0-rc.1`, Node `v24.18.1`,
OpenSpec CLI `1.16.0`, built plugin from merged `main` (`4dc981d4e`), a throwaway
`DSH_HOME` with a fresh `probe` profile installed from the local setup bundle, and a
disposable git workspace (`openspec/changes/probe-change` with a nested
`specs/alpha/spec.md`, `openspec/changes/probe-rename`, one accepted spec `alpha`,
empty archive tree). Two distinct sessions ran in two separate headless Chromium
(Edge 159) browser profiles against the same Host and both displayed the OpenSpec
Changes root; the panel's `FileWatch` React hook state exposed each resource's
`useResource` result (`status`, version, live/settled).

Initial subscriptions in **both** sessions: 7 regular-file paths reported
`status: live` with a version string; 3 directory paths (`openspec/changes`,
`openspec/changes/probe-change/specs`, `openspec/changes/probe-rename/specs`)
reported `status: failed`, `version: null`, `live: false`. The directory resources
never became live and produced no version events during any operation.

| Operation | Observed resource result in both sessions | Automatic delivery? | Fallback / manual result |
| --- | --- | --- | --- |
| Atomic temp-file rename of `openspec/changes/probe-change/proposal.md` | File watch `live`; version changed in both sessions (2 versions observed each) | Yes, both rows updated to `Atomic renamed summary.` | Not needed |
| New active change directory `probe-new` | `openspec/changes` stayed `failed`, no version | No; both sessions kept the 2 old rows after 9 s | Native Refresh (`Ctrl+Alt+R`) in each session updated both to 3 rows including `probe-new` in 4.1 s |
| Rename `probe-rename` → `probe-renamed` | `openspec/changes` stayed `failed`, no version | Rows updated in both (~5.2 s) via disappearance of the old watched files, not a directory event | Native Refresh remains the fallback |
| Nested delta create `probe-change/specs/beta/spec.md` | `.../probe-change/specs` stayed `failed`, no version | Isolated rerun: No; directory-only change left rows unchanged after 9 s (the full sequence showed it after a pending read from the previous fallback) | Native Refresh in each session updated both rows with `deltaCapabilities: ['alpha','beta']` (specs 2) in 2.7 s |
| Nested delta delete of `beta` | `.../probe-change/specs` stayed `failed`, no version | Rows dropped `beta` in both (~3.5 s) via disappearance of the watched `beta/spec.md`, not a directory event | Native Refresh remains the fallback |
| Accepted spec creation `openspec/specs/gamma/spec.md` (both sessions on Specs) | `openspec/specs` stayed `failed`, no version | No; both sessions still showed only `alpha` after 9 s | Native Refresh in each session updated both capability lists to `['alpha','gamma']` in 2.6 s |
| External move of active `probe-new` to `openspec/changes/archive/2026-12-14-probe-new` | `openspec/changes` stayed `failed`, no version | Active row removed in both (~2.7 s) via disappearance of its watched files; Archive total stayed `0` until refresh/return | Native Refresh / hidden-to-visible return is the fallback for membership/archive totals |

Conclusion for 3.1: the supported Host's client `file` provider delivers regular-file
access, versions and cross-session updates (atomic replacement and file disappearance
work), but it does **not** provide directory access/events: directory paths report
`failed` with no version. Directory discovery (new change, nested delta creation,
accepted spec creation, archive membership) must not be claimed; it requires the
documented fallback: native Refresh or hidden-to-visible return rechecks the selected
source and family membership. That fallback is implemented in
`ChangeListObservation`/`DirectoryObservation`/visible-return logic and was verified
on the real Host via native Refresh in both sessions above. No code correction was
needed beyond the existing fallback; the directory-interface gap from the earlier
spec review is confirmed as a supported-Host limitation, not an assumed capability.

## Windows measurements 2.8 / 3.6

Environment: Windows, Node `v24.18.1`, OpenSpec CLI `1.16.0`, supported Host
`0.3.0-rc.1`, built plugin from merged `main` (`4dc981d4e`), isolated throwaway
`DSH_HOME`/profile installed from the local setup bundle. Workload: disposable git
workspace with **5 active changes, 154 archived changes, 35 accepted specs, and 2,694
files under `openspec/changes/archive`** (verified with `openspec list --all --json`,
`openspec list --specs --json`, and a recursive file count). Headless Edge 159 was
driven through the browser DevTools Protocol; timings were taken with
`performance.now()` (open metrics, in page) and Node's monotonic clock immediately
before file writes (save metrics) until the visible DOM condition. **30 independent
samples per metric**; p95 is nearest-rank (`ceil(0.95*n)-1`, the 29th ordered value for
n=30). Baseline files were restored after the save runs.

- **Warm second-session open**: first session settled (Changes rows and Archive
  total loaded, Host warm); each sample used a fresh page context for the second
  session on the same workspace and measured from clicking the sidebar's OpenSpec
  entry to 5 usable active rows, including the Host identity-confirmation round
  trip.
- **Cold open**: each sample used a fresh Host process (empty Host snapshots) and a
  fresh page context; from clicking OpenSpec to 5 usable active rows.
- **Save → visible known-file text**: both the Changes root tab and a change detail
  tab (`prepare-epsilon-release`) open in the right sidebar; atomic temp-file rename
  of the known `proposal.md`; from rename completion to the new marker visible in the
  open detail.
- **Task save → CLI-confirmed counts**: same two open tabs, detail on Tasks; write
  `tasks.md` toggling task 2; from write completion to the header progress label
  backing CLI-confirmed count (`2/8 tasks` / `1/8 tasks`), not the local checklist.

| Metric | Threshold | n | min | p50 | p95 | max | Result |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Warm second-session open incl. identity confirmation | ≤ 250 ms | 30 | 93.8 ms | 132.8 ms | **200.1 ms** | 215.2 ms | Pass |
| Cold open, fresh Host + fresh page context | ≤ 3,500 ms | 30 | 1,788.7 ms | 2,245.9 ms | **3,934.7 ms** | 3,988.6 ms | **Miss** by 434.7 ms (2 of 30 samples >3.5 s; median passes) |
| Save → visible known-file text | ≤ 1,000 ms | 30 | 341.6 ms | 360.8 ms | **433.2 ms** | 444.5 ms | Pass |
| Task save → CLI-confirmed counts | ≤ 3,500 ms | 30 | 1,883.9 ms | 2,274.9 ms | **3,346.3 ms** | 4,274.2 ms | Pass |

Raw samples (ms, in run order):

- Warm: `[179.9, 171.6, 151, 110, 123.7, 200.1, 215.2, 166.2, 158.7, 141.7, 122.6, 148.1, 143, 100.9, 118.9, 107.6, 93.8, 123, 131, 101.8, 112, 137.5, 148.4, 129, 132.8, 100.3, 101.3, 151.3, 154.6, 193.4]`
- Cold: `[3310, 2119.9, 2649.5, 1886.8, 2997.9, 2854.1, 1986.2, 3988.6, 3477.3, 2085.2, 2167.3, 2887.6, 3934.7, 2592.5, 1866.1, 2125.8, 2139.7, 2118.2, 1827.8, 2356.2, 1788.7, 1959.1, 1888.3, 2349.7, 2377.7, 2416, 2245.9, 2675.2, 3278.9, 1902.5]`
- Save text: `[377.3, 444.5, 374.4, 362.2, 350.5, 346.9, 348.9, 344.1, 361.1, 360.8, 369, 345.5, 345, 354, 356.6, 366.8, 409.2, 353.2, 389.9, 341.6, 342.6, 347.4, 351.4, 348.7, 389.3, 369.3, 372.9, 433.2, 389.6, 382.1]`
- Task progress: `[2956.1, 3110, 2860.8, 2589.9, 3346.3, 4274.2, 2247.7, 2413, 2296.3, 2446.4, 2076.5, 2274.9, 2451.4, 2024.5, 2222.7, 2583.1, 2140.8, 2283.3, 2015.7, 2225.6, 2068.7, 3109, 2368.5, 2701.8, 1912.6, 1895.3, 2097.7, 2237.8, 1968.7, 1883.9]`

Result: warm second-session open, save-to-visible text and task-save-to-CLI-counts
meet their targets. Cold open **misses** its ≤3.5 s p95 target at 3,934.7 ms
(nearest-rank n=30; median 2,245.9 ms; only 2 of 30 samples exceed 3.5 s). This needs
an owner-accepted documented exception or a scope/optimization change; 2.8 is not
ticked silently. Tasks 1.5 and 3.6 are ticked with their docs and passing evidence;
2.8's description/profiling and 3.6 timing are recorded in `docs/plugins.md`; the
full integration gate (3.7) remains with the tail lane. No measurement was taken
against the live/Desktop profile or the dev host.

### Cold-open profiling (2026-12-14)

Instrumented five fresh Host + fresh page cold opens with browser CDP network/DOM
timestamps and a throwaway Host preload tracing child-process spawns (no repo files
changed for the trace):

- Client click → panel mounted and active-list request started: **44.5–55.5 ms**.
- Host `openspec list --json` child process (`cmd.exe /d /s /c "openspec ..."`):
  **1,887.5–2,978.9 ms** (direct CLI runs on the same fixture were ~1.0–2.0 s).
- Request duration: **1,709–2,410 ms** in the normal samples; 5 rows became visible
  **20–55 ms** after the response.
- Post-CLI Host work (active-row file facts + review summaries + response): roughly
  **100–170 ms** typical (one loaded sample ~420 ms). Totals requests start after
  the rows response, not on the critical path.
- No separate identity wait exists: workspace identity and version are returned in
  the same active-list response.

The dominant cost is the required cold Windows CLI process startup, and the fresh
Host simultaneously runs unrelated setup background commands (`gh api`, `glab`,
git worktree checks) that add CPU contention (machine load observed at 42–84% from
other sessions/antivirus during profiling). A small safe Host overlap of review
summaries with file enrichment was implemented (below) and saves at most part of
the ~100–170 ms post-CLI slice; it cannot remove the multi-second CLI tail while
preserving the required one `list --json` read before paint and empty cold snapshots.
Options are a clean quiet-machine re-measurement of the same fixed harness, an
owner-accepted exception for the documented cold p95, or an explicit scope change
(prewarm/cache or non-CLI membership); 2.8 remains open.

### Post-CLI overlap optimization (review summaries + file enrichment)

`active=1` and `row=<name>` now start `workflowsReviewStatus.summaries` as soon as the
shared active CLI rows settle, concurrently with `enrichActiveChanges`; the existing
review-fact attachment still runs after both settle, missing summaries still leave
rows usable with `reviewAvailable: true`, and the route payload/contract is unchanged.
Two route tests were added first and failed on the previous code with
`AssertionError: expected [] to deeply equal [ [ 'add-auth' ] ]`:
`starts active-row review summaries alongside row file enrichment` and
`starts a saved row’s review summary alongside its file enrichment`. Both pass after
the change (427 tests total).

Controlled route benchmark before/after on the same 5-active-change workload fixture,
real file enrichment, real list JSON, mocked spawn and a stub review summary delay
(alternating baseline/optimized; baseline is built `lib/index.js`, optimized is the
compiled `opt-lib/index.js`):

| Summary delay | Baseline median | Optimized median | Saved median |
| ---: | ---: | ---: | ---: |
| 0 ms (30 pairs) | 21.45 ms | 21.16 ms | 0.29 ms |
| 25 ms (30 pairs) | 56.02 ms | 45.37 ms | 10.65 ms |
| 100 ms (15 pairs) | 151.10 ms | 132.07 ms | 19.03 ms |
| 250 ms (15 pairs) | 277.02 ms | 271.63 ms | 5.39 ms (noisy under 97–100% machine load) |

The overlap saves roughly the file-enrichment duration only when review summaries
take longer than that slice (observed ~10–19 ms; the delay-250 run was noisy under
external load). A real-Host smoke on the optimized build succeeded: one fresh
Host/page sample showed 2,451.2 ms to visible rows (CLI spawn 2,161.7 ms, post-CLI
219.2 ms). A clean post-optimization n=30 cold rerun was not usable while external
sessions held machine load at 97–100% (observed rows 5.6–11.6 s); its partial A/B
data is intentionally not treated as acceptance evidence. The earlier clean n=30
cold result remains **p95 3,934.7 ms, miss**; this safe micro-optimization cannot
close the 434.7 ms gap, and 2.8 stays unticked pending quiet re-measurement or owner
exception/scope decision.

## Task-review fix round (2026-12-15)

Merged `main` at `5dcc089d9` and fixed the accumulated task-review findings on the
plugin-openspec lane:

- **P0 membership security:** `fast=1` and named parts may reuse last-confirmed
  membership only for a save-triggered refresh carrying `observe`; manual Refresh,
  Retry, hidden-to-visible return and non-save part reads validate the current CLI
  family list, and a negative check never serves cached parts. Known-file reads
  needed by the same save carry the observation token on their part requests.
- **`WorkspaceReads` hardening:** retain last-confirmed values only for membership
  reads (`rows`/`activeRows`), bound recent observation tokens and applied
  `path@version` parts (late duplicate A/B/A and reordered repeats of already
  applied versions join current work; a batch with a new version advances), join the current version on obsolete errors,
  retry stale reads with the normal current-version path (no forced extra CLI),
  and never return a result from a replaced/evicted workspace state.
- **Client behavior:** detail/capability watches wait for CLI-confirmed names;
  schema task paths survive a failed task refresh and recover; hidden observation
  loss does not schedule a second debounce after the visible-return check; a first
  failed remount drops remembered continuity; review settlement forces fresh row
  summaries (FINDINGS→PASS); direct detail responses carry engine availability;
  normal row saves preserve confirmed Archive/Specs counters and Host capabilities
  while a removed row reopens Archive/preview; counters, preview, Retry and picker
  version advances reconcile the list once; root-loss archive POST clears only the
  current binding generation; a selected unloaded Specs artifact requests its own
  `artifact=specs` fast response when shared bodies/deltas fail.
- `docs/plugins.md` documents the membership/save-token boundary, bounded
  membership retention, token/file-version replay handling, review detail polling,
  counter/row/Retry reconciliation, confirmed subscriptions and independent Specs
  loading. `tasks.md` section 6 records this fix round.

Red evidence (new regression tests kept, pre-fix `src/` restored from
`5dcc089d9` temporarily):

- `change-detail.test.ts -t "spec-review regressions"`: **9 of 11 failed**, e.g.
  stale membership returned 200 instead of 400, `lastConfirmed` retained
  non-membership keys, obsolete error rejected instead of joining version 2,
  stale route retry timed out, evicted workspace state returned version 0,
  A/B/A + batch spawned 4 CLI children instead of 2, duplicate-save card timed
  out, engine availability was undefined and archive root refusal lacked `code:
  'root'`. Two tests passed on old code as coverage guards (cached-root refusal and
  delta requirement-count refresh).
- `panel.test.ts -t "spec-review regression fixes"`: **10 of 11 failed**, e.g.
  canceled/unconfirmed details created 4/1 watches, failed task refresh lost the
  plan.md watch, archive root refusal threw plain `Error`, remount continuity
  stayed true, direct card made 0 live-review calls, row save/removal and Retry
  left counters pending/stale, Specs fast artifact was not requested and preview
  Retry did not reload the list. The remaining test passed as a coverage guard.
- `apply-picker.test.ts`: corrected the missing-version test to hold the session
  binding and assert confirmed `versionOf`; this passed on the pre-fix code because
  the picker behavior was already fixed in 4.8 (missing-test correction, not a
  behavioral red).

Post-fix checks (all on the lane worktree):

- `pnpm exec vitest run packages/plugin-openspec/test` — 9 files, **449 tests
  passed**, exit 0.
- `pnpm exec tsc -p packages/plugin-openspec/tsconfig.json --noEmit` — exit 0.
- `pnpm exec biome check --write` on touched source/test files, then check — exit 0
  (6 warnings, 1 pre-existing info).
- `pnpm exec biome check docs/plugins.md` — exit 0.
- `pnpm build` — exit 0 (29 packages, 10 client bundles); `pnpm gen` — exit 0
  (964 files, 932 vendored files). Generated changes are limited to
  `packages/plugin-openspec/lib/**` and its vendored copy under `packages/setup`.
- `pnpm gen:check` — exit 0 (`964 generated files match`); `pnpm validate:repo`
  — exit 0 (2290 files scanned, no problems).

`2.8` remains open for the cold p95 miss/quiet re-measurement or owner decision;
`3.7` integration and the full gate remain with the lead residual. No live/desktop
profile was modified.

## Fresh section1 follow-up (2026-12-15)

Fixed the two follow-up findings on top of `56faf3549`:

- **P0 provisional cache bypass:** save-triggered `fast` and named-part responses that
  use last-confirmed membership are now executed through a non-retained preview path;
  their results never enter the shared route cache. Ordinary fast/named-part requests
  validate current family membership before any retained part is returned, so after
  the replacement CLI returns an empty list and progress confirms `400`, repeated
  fast/bodies requests without `observe` also return `400` and never the old proposal
  text.
- **P1 new file version in a batch token:** removed the super-set-is-same-batch
  shortcut. A token advances when any `path@version` part has not been applied, even
  if it also repeats older versions. A token whose parts are all already applied
  (a duplicate/reordered repeat) still joins without advancing. Sequence A, A+B, B:
  A → version 1/CLI 1; A+B with new B → version 2/CLI 2; later standalone B → joins
  version 2 without a third CLI; both old and new responses/cache return the final
  version 2 count 2.

Red evidence on pre-fix `src/` from `56faf3549` with both new tests kept
(`change-detail.test.ts -t "section1 fresh findings"`): **2 of 2 failed** — stale
preview returned `200` instead of `400` (P0), and the A+B batch spawned only 1 CLI
instead of 2 (P1). Post-fix the same two pass.

Post-fix checks: `pnpm exec vitest run packages/plugin-openspec/test` — 9 files,
**451 tests passed**, exit 0; `pnpm exec tsc -p packages/plugin-openspec/tsconfig.json --noEmit`
— exit 0; Biome check on touched Host/test files — exit 0; `pnpm build` — exit 0
(29 packages, 10 client bundles); `pnpm gen` — exit 0 (1002 files, 970 vendored
files; generated changes limited to the OpenSpec plugin and its vendored copy);
`pnpm gen:check` — exit 0 (1002 generated files match); `pnpm validate:repo` — exit
0 (2414 files scanned, no problems); `pnpm exec biome check docs/plugins.md` — exit
0. No full gate or workflows review was run; `2.8` and `3.7` remain with lead/owner.

## Second fresh section1 follow-up (2026-12-15)

Fixed the remaining seven P1s on top of merged `68fd6673a` (plus the already
described forced-read preflight ordering):

- **Forced/Retry ordering:** `forcedReadReconciles` now runs before the cached
  membership preflight. A forced `fast` or named-part read invalidates first and
  validates the name against its single new CLI result, so a previously refused
  name recovers through `fresh=1`/Retry; a cold forced read uses one `list --json`,
  and subsequent parts reuse that confirmed version without another CLI.
- **Manual Refresh parts:** `useChangeRead` passes only an observed-save token to
  parts; manual `verify` stays on the header, and parts load on the confirmed
  version without extra CLI calls.
- **Repeated disappearance:** disappearance tokens include the last observed
  version (`@absent:<previous>`), so delete → restore → delete yields distinct
  tokens and versions while exact repeats remain duplicates. FileWatch forwards
  its previous baseline on loss.
- **Review settlement:** settlement row refresh uses `verify` (`fresh=1`, no
  displayed `version=`), forcing fresh summaries regardless of a stale displayed
  version; two visible sessions with FINDINGS→PASS both pick up PASS.
- **Picker version:** `requestPickerChangeList` emits an `advanced` binding notice
  when its confirmed version increases for the same workspace; an open RootBody
  reconciles its list once and adopts the newer counters.
- **Same-version row removal:** `removedKnown` clears the confirmed Archive count,
  its request mark and preview marks even when the removal response keeps the
  current list version, so Archive and preview re-read correctly.
- **Independent Specs:** loading Specs on its own no longer removes `bodies` from
  `pending`; selecting Design afterward still requests and renders the Design
  artifact even when bodies failed.

Red evidence on pre-fix `src/` from `68fd6673a` with new regression tests kept:

- Host `section1 forced-read recovery`: **2 of 3 failed** — cold forced read
  spawned 2 CLI lists instead of 1, and restored-name forced read returned 400
  instead of 200 (the direct disappearance-token unit passed old code as a token
  guard; the client absence/FileWatch test went red).
- Panel `section1 follow-up fixes` + strengthened existing review/Specs tests:
  **7 of 8 failed** — review row URL carried `version=0`, second-session PASS was
  not observed, independent Specs blocked Design, manual Refresh put `fresh=1` on
  parts, disappearance token stayed plain `@absent`, picker left the open list at
  v1, and same-version removal kept Archive 1. The client Retry test passed on old
  client code (Host forced-read tests provide the red for that path).

Post-fix checks: `pnpm exec vitest run packages/plugin-openspec/test` — 9 files,
**459 tests passed**, exit 0; `pnpm exec tsc -p packages/plugin-openspec/tsconfig.json --noEmit`
— exit 0; Biome check on touched source/test files — exit 0 (6 warnings); `pnpm build`
— exit 0 (29 packages, 10 client bundles); `pnpm gen` — exit 0 (1032 files, 1000
vendored files; generated changes limited to the OpenSpec plugin and its vendored
copy); `pnpm gen:check` — exit 0 (`1032 generated files match`); `pnpm validate:repo`
— exit 0 (2447 files scanned, no problems); `pnpm exec biome check docs/plugins.md`
— exit 0. No full gate/workflows review; `2.8` and `3.7` remain lead/owner residual.

## Final typecheck and regression hardening (2026-12-15)

Fixed the three P1s from the final review on top of merged `55fac2234`:

- **Check TypeScript errors:** kept tuple types through all four observation
  `map` sites with `as const`; narrowed `base.current` to a non-optional local
  before the independent Specs merge; corrected test literal typings
  (`CliRow`/verdict literals). `tsconfig.check.json` initially exited `2` with
  TS2345 at client lines ~1870/2577/2802 plus TS2322 at the Specs merge and the
  two test typings; now both `pnpm exec tsc -p tsconfig.check.json --noEmit
  --incremental false` and the package typecheck exit `0`.
- **Save token coverage:** the schema-task save regression now asserts `fresh=1`
  and the exact header `observe` token for every requested part (`bodies`,
  `commit`, `progress`, `tasks`), while the manual Refresh regression asserts
  parts carry neither `fresh=1` nor `observe`. Mutation red evidence: temporarily
  dropping the part freshness object made the strengthened save test fail
  (`expected [] to deeply equal [ Array(4) ]`, exit `1`); restored code passes.
- **Archive removal coverage:** the removal regression now uses version `1` for
  the initial list, Archive counter and both row responses; after the first row
  save it verifies one Archive request and zero preview requests, and after the
  same-version `row: null` response it asserts exactly **two** Archive requests,
  **one** preview request, and `Changes 0 / Specs 0 / Archive 3`. Mutation red
  evidence: deleting the reset request-mark lines made the test fail with
  `expected 1 to be 2` (Archive requests), exit `1`; restored code passes.

Post-fix checks: `pnpm exec vitest run packages/plugin-openspec/test` — 9 files,
**459 tests passed**, exit 0; package `tsc` — exit 0; `tsconfig.check.json` `tsc`
— exit 0; Biome on touched source/tests — exit 0 (6 warnings). Build/gen/
gen:check/validate: `pnpm build` exit 0 (29 packages, 10 client bundles); `pnpm gen`
exit 0 (1034 files, 1002 vendored files; generated changes limited to the OpenSpec
plugin and its vendored copy); `pnpm gen:check` exit 0 (`1034 generated files
match`); `pnpm validate:repo` exit 0 (2459 files scanned, no problems). No full
gate/workflows review; `2.8` and `3.7` remain lead/owner residual.

## Tail remeasurement attempt (2026-12-16)

Fast-forwarded `lead/speed-panel` to `main` at `2e911770b` (`7.0.0-rc6`) and
recreated the representative fixture from the same `make-fixture.mjs` in an isolated
`.tmp/acceptance-speed-panel` workspace: **5 active changes, 154 archived changes,
35 accepted specs, 2,694 files under `openspec/changes/archive`**. The throwaway probe
profile linked the lane's `packages/setup` bundle and the installed Host is now
`0.3.0-rc.2` (Node `v24.22.3` inside the Host runtime).

No new acceptance p95 was recorded. At measurement time the machine was saturated
(`Win32_Processor.LoadPercentage` 100% on 8 logical cores with 10+ concurrent Vitest
processes from other lanes); fresh Host URL announcements took 38–60 s and one attempt
stalled past 150 s, while the copied probe profile's session state did not bind before
wrap-up. A clean quiet-machine paired run is therefore still required before replacing
the recorded result. The 2026-12-14 clean n=30 run above remains the only acceptance
measurement: warm second-session open p95 **200.1 ms** (pass, ≤250 ms), cold open p95
**3,934.7 ms** (miss by 434.7 ms against ≤3,500 ms; median 2,245.9 ms), both with page
and Host snapshots cold on the cold samples. Task `2.8` stays open for the cold target
(quiet remeasurement or owner-accepted exception); task `3.7` and the full gate stay
with the lead.

Checks on `2e911770b` in this lane (no source edits):

- `pnpm exec vitest run packages/plugin-openspec/test` — 9 files, **459 tests passed**, exit 0.
- `pnpm exec tsc -p packages/plugin-openspec/tsconfig.json --noEmit` — exit 0.
- `pnpm exec tsc -p tsconfig.check.json --noEmit --incremental false` — exit 0.
- `pnpm exec biome check docs/plugins.md` — exit 0.
- `pnpm gen:check` — exit 0 (`1066 generated files match`).
- `pnpm validate:repo` — exit 0 (2557 files scanned, no problems).
- `pnpm exec openspec validate speed-up-openspec-panel --strict` — exit 0.

No `pnpm build`, `pnpm gen` or full `pnpm check` ran in this docs/measurement
increment.

## Owner decision (2026-12-18)

The owner explicitly accepted option A for task 2.8: accept the documented cold-open p95 miss
(3,934.7 ms against the 3,500 ms target; warm second-session open 200.1 ms and the save metrics
remain within their targets) as a documented exception, instead of a quiet n=30 remeasurement or a
scope/optimization change. This records the owner decision required by task 2.8; the integration
gate in task 3.7 remains separate.

## Integration gate (2026-12-18)

On the pinned revision `5d3394d29` (main `7.4.0` merged with the spec-review and task-review fix
commit `d85c4f50a`), with `VITEST_MAX_WORKERS` unset at the configured four-worker cap:

- `pnpm check` — exit 0; typecheck, lint and build passed; **395 test files passed, 8,674 tests
  passed, 17 skipped** (1,271.85 s). Earlier `pnpm check` attempts on `265f5bef1` and `d85c4f50a`
  failed on timing-sensitive suites and the known review-host flake under shared host load; the
  merged revision's run completed green and is the recorded integration result.
- `pnpm gen:check` — exit 0 (`1068 generated files match`).
- `pnpm validate:repo` — exit 0 (2,569 files scanned, no problems).
- `openspec validate speed-up-openspec-panel --strict` — exit 0.
- `pnpm exec vitest run packages/plugin-openspec/test --retry=0` — 9 files, **461 tests passed**.
- `pnpm exec tsc -p packages/plugin-openspec/tsconfig.json --noEmit` — exit 0.

The spec-review and task-review P0 repairs are in `d85c4f50a`: observation tokens carry only
deterministic opaque identifiers and versions (no file paths); a Host-confirmed absent item clears
the open card, parts and actions, and a vanished observed file forces a current membership check;
closing a view before its debounced save reconciliation forgets the pending observed versions so
reopening runs one source check and paints the saved text. The P1 observations stay recorded in
the local review records as non-blocking follow-ups.