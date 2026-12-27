# Proposal

## Why

The OneDev forge provider already exists on the feature branch and passes its focused tests, but
Explore found delivery gaps before it can be relied on. A transient patch-read error is cached as
zero changed lines for that head forever. Head-branch discovery stops after the first 100 OneDev
results. The branch also predates current `origin/main` and has not passed real UI acceptance or a
pull-request gate.

## What Changes

- Keep only successful and explicit over-1-MiB results in the per-pull-request statistics cache.
  Retry transient patch failures on a later status read and invalidate cached statistics when the
  pull request's target branch identity changes.
- Page through OneDev head-branch query results with offset-based requests, deduplication,
  short-page termination, repeated-page protection, and a 1,000-item safety cap.
- Update the OneDev plugin documentation for retries, oversized patches, and head-lookup bounds.
- Regenerate and commit the plugin runtime under `lib/` and its setup-vendored copy after the
  source changes.
- Deliver the existing provider through real DSH UI acceptance, the full affected gate, independent
  integration review, a sanitized GIF, and a pull request updated from current `origin/main`.
- Explicit non-goals: changing the DSH snapshot contract for unknown statistics, review threads and
  discussions, reviewer assignment, auto-merge, branch updates, check reruns, reviewer search,
  multiple OneDev servers, fork pull requests, and OneDev deployments under a URL subpath.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `onedev-cli`: statistics caching and retry behavior and bounded paginated head-branch lookup;
  provider registration, status mapping, actions, and Session binding requirements remain.

## Impact

- Affects only the OneDev plugin provider, its tests, and its user documentation. No DSH client
  changes, new dependencies, or configuration keys are introduced.
- Normal OneDev servers keep their current behavior. Large patches still display `+0 −0`, transient
  failures no longer poison the cache, and more than 100 matching open pull requests are discovered
  up to the safety cap.
