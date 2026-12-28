# Spec Delta

## MODIFIED Requirements

### Requirement: OneDev pull-request status and checks

The provider SHALL map OneDev pull requests into DSH snapshots and briefs. Brief polls MUST skip
statistics. Statistics MUST be counted from hunks and cached per head and target identity; only
successes and over-cap results persist. Transient failures MUST be retried, target changes MUST
invalidate the cache, and patches over 1 MiB MUST yield zero lines. Older servers MUST work through
patch-info and authenticated patch download.

#### Scenario: Status snapshot

- **WHEN** a watched OneDev pull request is polled
- **THEN** the snapshot carries its current state, branches, reviewers, conflicts, build checks
  with states, changed-line counts, merge method, and merge readiness

#### Scenario: Brief poll

- **WHEN** only brief watchers remain
- **THEN** the provider returns title, state, draft, mergeability, review decision, and check
  rollup without requesting patch statistics

#### Scenario: Patch fallback

- **WHEN** the diff endpoint answers 404
- **THEN** the provider reads patch info and downloads the patch with the resolved bearer token
  using the returned project and commit range

#### Scenario: Oversized diff

- **WHEN** a pull-request patch exceeds the statistics cap
- **THEN** the status succeeds with zero changed lines and later polls at that head and target
  reuse the over-cap result without another patch request

#### Scenario: Transient patch failure retried

- **WHEN** a patch read fails for a reason other than the size cap and a later poll at the same
  head and target succeeds
- **THEN** the first snapshot reports zero lines without caching the failure and the later snapshot
  reports the counted lines

#### Scenario: Target identity changes

- **WHEN** the target branch or the host-reported target head changes while the pull-request head
  stays the same
- **THEN** cached statistics are invalidated and read again from the new comparison

## ADDED Requirements

### Requirement: OneDev head-branch lookup pagination

The provider SHALL page through OneDev's head-branch query with offset increments and a count of
100. It MUST stop on a short page, a repeated page, or after ten pages, deduplicate matches by
pull-request number, and return every same-project open match found up to the 1,000-item safety cap.

#### Scenario: Multiple pages

- **WHEN** more than 100 open pull requests match the source-branch query
- **THEN** the provider requests the next offset and returns deduplicated same-project matches from
  every page

#### Scenario: Short final page

- **WHEN** a page returns fewer than 100 items
- **THEN** the provider stops without requesting another offset

#### Scenario: Repeated page

- **WHEN** the server returns a page containing no new pull-request numbers at the next offset
- **THEN** the provider stops without duplicate references or an unbounded request loop

#### Scenario: Filtered-only page continues

- **WHEN** a full page yields no surviving same-project matches after filtering and a later page
  yields a match
- **THEN** the provider continues past the filtered-only page and returns the later match

#### Scenario: Malformed later page

- **WHEN** a later page is not an array
- **THEN** the lookup returns the sanitized unavailable failure without partial references

#### Scenario: Safety cap

- **WHEN** ten pages each return 100 new items
- **THEN** the provider returns the matches found and does not request an eleventh page

#### Scenario: Matching filters remain

- **WHEN** query rows differ by source branch, source or target project, or non-open state
- **THEN** the provider excludes them from the returned references on every page
