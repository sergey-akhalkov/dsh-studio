# Spec Delta

## ADDED Requirements

### Requirement: Delivery milestone record

The workflow SHALL keep `openspec/changes/<name>/reviews/delivery.json`, schema `1`, holding only
delivery facts: optional `planPr` and `implementationPr` (`url`, `state: open|merged`, required
hex `mergeCommit` when merged and forbidden when open), optional `release` (`state: released`,
optional `version`) and optional boolean `sync`. Archive state derives from the change folder.
`reviews/**` SHALL be excluded from plan and integration digests.

#### Scenario: Plan PR record

- **WHEN** the plan PR opens
- **THEN** `planPr` holds its non-empty URL and `state: open`

#### Scenario: Merged PR record

- **WHEN** a PR is confirmed merged
- **THEN** its state is `merged` and its required `mergeCommit` is a 7–40 character hexadecimal SHA

#### Scenario: Implementation PR record

- **WHEN** the implementation PR opens
- **THEN** `implementationPr` holds its URL and `state: open`

#### Scenario: Release and sync confirmation

- **WHEN** the release is published or delta specs are confirmed synced
- **THEN** the record holds `release: { state: "released", version? }` and/or `sync: true` only from
  those confirmed facts

#### Scenario: Archive is derived

- **WHEN** the change is archived into its dated archive folder
- **THEN** archive state comes from that folder and is never stored in the record

#### Scenario: Record excluded from review digests

- **WHEN** `reviews/delivery.json` is added or updated
- **THEN** the plan-input and implementation-input digests remain unchanged and existing review PASS
  records stay current

#### Scenario: Optional fields

- **WHEN** a delivery event has not happened yet
- **THEN** its record field is absent and the UI reports it as pending rather than false

### Requirement: Delivery record sequence validation

The workflow SHALL reject `reviews/delivery.json` as a whole when its JSON or schema is invalid,
it contains unknown fields, `mergeCommit` is present on an open PR, `implementationPr` exists
without a merged `planPr`, `release` or `sync: true` exists without a merged implementation PR, or
both PR URLs match unless both are merged. A rejected record SHALL grant no delivery milestone and
SHALL show a correction diagnostic naming the file and reason.

#### Scenario: Implementation PR before plan merge

- **WHEN** the record has an `implementationPr` and `planPr` is absent or `open`
- **THEN** the record is invalid and no milestone after Explore is granted

#### Scenario: Merge commit on open PR

- **WHEN** `planPr` or `implementationPr` is `open` and carries `mergeCommit`
- **THEN** the record is invalid

#### Scenario: Missing merge commit on merged PR

- **WHEN** `planPr` or `implementationPr` has `state: merged` and no `mergeCommit`
- **THEN** the record is invalid

#### Scenario: Release or sync before implementation merge

- **WHEN** `release` exists or `sync` is true while `implementationPr` is absent or not merged
- **THEN** the record is invalid

#### Scenario: Duplicate PR URLs

- **WHEN** plan and implementation PR URLs are equal while either state is not `merged`
- **THEN** the record is invalid; equal URLs are accepted only when both are `merged` for the
  documented in-flight single-PR migration

#### Scenario: Schema and unknown fields

- **WHEN** `schema` is not `1`, JSON is malformed, a state is unknown, `release.state` is not
  `released`, a hex commit is malformed, an unknown field appears or an existing file cannot be read
- **THEN** the record is invalid and the correction warning names the problem

#### Scenario: Invalid record keeps only local facts

- **WHEN** the record is invalid for an existing change
- **THEN** Explore stays done when Propose has started, active stage is Propose, task counts,
  review facts and the archived-folder fact remain visible as warnings, no later stage is done,
  Apply and Archive are closed, and Done-Done is false

#### Scenario: Valid sequence

- **WHEN** the record progresses plan PR open, plan PR merged, implementation PR open,
  implementation PR merged, release `released` and `sync: true`
- **THEN** every intermediate record is valid and maps to its milestone

#### Scenario: Missing record

- **WHEN** a change has no `reviews/delivery.json`
- **THEN** the read returns legacy mode, no delivery milestone is invented and Done-Done is not shown

### Requirement: Delivery facts are confirmed at handoffs

An agent SHALL write or update a delivery fact only at the matching handoff or after the owner
confirms the underlying event, and SHALL deliver the update by commit and push on the branch, PR
or records-only follow-up it belongs to. It MUST NOT infer merge, release or sync from branch name,
task count, version bump or local git alone, and MUST NOT merge, auto-merge, release, sync or
archive.

#### Scenario: Plan PR opened

- **WHEN** the plan-only PR opens after current spec-review PASS
- **THEN** the agent writes `planPr` open, commits and pushes it to the planning branch, verifies
  the PR head contains it, links the plan and review, and requests the owner's merge without
  merging

#### Scenario: Owner confirms plan merge

- **WHEN** the owner confirms the plan PR merged
- **THEN** on the implementation branch created from freshly fetched `origin/main` the agent updates
  `planPr` to `merged` with `url` and the confirmed `mergeCommit`, commits and pushes it, and only
  then starts Apply; before that confirmation Apply does not start

#### Scenario: Plan edited after merge

- **WHEN** plan inputs change after the recorded plan PR merge
- **THEN** a fresh spec PASS alone does not enable Apply; the agent opens an updated or new
  plan-only PR containing the changed plan, waits for the owner to merge it, records the updated
  `planPr.url` and `mergeCommit` on the implementation branch by commit and push, and only then
  resumes Apply; Review stays confirmed and Apply shows an updated-plan warning until then

#### Scenario: Implementation PR opened

- **WHEN** the implementation PR opens after Apply, Verify, gates and integration PASS
- **THEN** the agent writes `implementationPr` open, commits and pushes it to the implementation
  branch, verifies the PR head contains it, links the evidence and requests the owner's merge
  without merging

#### Scenario: Owner confirms implementation merge

- **WHEN** the owner confirms that the implementation PR merged and its merge commit is verified
- **THEN** the agent prepares a records-only follow-up branch from refreshed `origin/main`, updates
  `implementationPr` to `merged` with the confirmed merge commit, ticks the PR-merged task, commits
  and pushes, opens the records-only follow-up PR and requests the owner's merge without merging

#### Scenario: Release and sync confirmation

- **WHEN** the release is published or the synced delta specs and archive are confirmed by the owner
- **THEN** `release.state: released` and/or `sync: true` are recorded only from that confirmation;
  release state `not-required` is never accepted and never grants Done-Done

#### Scenario: No invented facts

- **WHEN** a PR is only opened or a branch, task count or version changed without owner
  confirmation of merge, release or sync
- **THEN** the record keeps the earlier state and never records a later fact

#### Scenario: Missing and invalid records

- **WHEN** the record is missing or fails validation
- **THEN** the workflow keeps legacy progress or shows the correction error respectively and never
  claims Done-Done
