# Design

## Statistics cache and target identity

The provider currently caches statistics under a key made from the change request and its head
commit and stores zero on every read error. That makes a transient network or server failure
indistinguishable from a small diff until the head changes. It also keeps stale counts when the
target branch moves without the head moving.

Replace the per-head map with one entry per change request. The entry records the head commit, a
target identity, and either counted lines or an explicit over-cap marker. The target identity is
built from the host's `targetBranch`, `baseCommitHash` when present, and the latest update's
`targetHeadCommitHash` when present; absent optional fields leave a less precise identity rather
than failing the snapshot. A changed head or target identity replaces the entry and starts a new
read.

Only a successful patch count and an explicit over-cap result are cached. `too-large` from a patch
or patch-info read becomes an over-cap entry with zero lines; any other failure returns zero for
that snapshot without storing an entry. The in-flight map deduplicates concurrent readers and is
cleared after both success and failure, so the next status poll retries. The in-flight key includes
the change request, head commit, and full target identity; a result is committed only while its
tuple still matches the current desired entry (a generation guard), so a late read for an old
target cannot overwrite or be joined by a newer target. The existing one-megabyte statistics cap
and patch-hunk counting remain unchanged. Brief polls still avoid statistics.

## Head-branch pagination

`findByHead` currently sends one `query-pull-requests` request with `count=100`. Replace it with a
loop over offsets `0, 100, ..., 900` using the same query, count, and filters. Each page is checked
for an array response; invalid responses fail the lookup with the existing sanitized failure.

Collect matching references in host order in a `Map<number, ChangeRequestRef>` so duplicate
numbers across pages do not repeat. Detect progress from raw page rows (their pull-request numbers
or a stable row fingerprint), not from filtered matches, so a page containing only forks or
other-project rows does not stop a later valid page. Stop when a page has fewer than 100 rows, when
the raw page repeats or adds no new raw number, or after ten pages (the 1,000-item signal cap). A
safety-cap cutoff returns the references already found instead of failing the lookup. Any later
page that is not an array fails the whole lookup with the existing sanitized failure and returns no
partial refs. The default branch and fork exclusions, source-branch equality, same source/target
project requirement, and open-state check stay on every page.

## Delivery and verification

The current branch `add-onedev-forge` contains the provider implementation at commit
`3677b6333` and is based on `v11.0.0-rc61`; `origin/main` is already `v11.0.0-rc63`. The new
change therefore runs its implementation lane on the existing branch for the two provider fixes
and docs, then the final serial group performs conformance, the full gate, an independent
integration review, a sanitized GIF of the real DSH Change requests panel and Session row, and a
pull request that merges or rebases current `origin/main` before confirming mergeability. A base
or code change after the gate reopens the gate and integration review.

The existing provider-level live probe and unit tests are evidence for the underlying endpoints,
but visible behavior still requires UI acceptance on a real OneDev pull request. The one-megabyte
over-cap display remains `+0 −0` because the DSH snapshot contract has numeric changed-line fields;
changing that contract is out of scope. Review threads, discussion activity, viewer lists,
auto-merge, branch updates, check reruns, reviewer search, multiple servers, forks, and subpath
deployments remain out of scope; the owner confirmed these boundaries during proposal clarification.
