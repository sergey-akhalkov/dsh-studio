# Proposal

## Why

The owner creates OpenSpec changes continuously, but every implementation currently needs a manual
request, so changes pile up faster than they are delivered. The repository needs an unattended process
that selects eligible changes, implements them in parallel, and returns each one as a review pull
request the owner can approve or annotate without starting a session.

## What Changes

- Add the `autobatch` capability, delivered by a new `@dsh-studio/plugin-autobatch` bundle that ships
  disabled by default: a Host tool for the durable batch board, a model-invocable `autobatch` skill
  that defines the tick protocol, and a command that prints the one-time Harness task for a checkout.
- A tick reads `openspec list --json`, filters and claims eligible changes, implements their lanes in
  worktrees, runs the existing review gates, and opens **one pull request per change**. The PR carries
  the code, the regenerated files, the checked tasks, and the review records; the change is not
  archived.
- The owner writes remarks in the PR; the tick updates the branch. A comment whose line is exactly
  `/approve` triggers an archive commit in the same PR, a wait for the pull request checks, and the
  merge.
- A monitor pass inspects every open automation pull request for new remarks, conflicts, failed
  checks, and inactivity, and escalates an unresolved condition to the owner.
- A separate release pull request bumps the one shared version after a quiet interval, only when
  changes merged since the last release, so a merged batch releases once and merging the release PR
  is the publication.
- The bundle is portable: a repository config file with machine-local overrides, and the setup
  installs the row disabled and creates no timer or scheduled task.

## Capabilities

### New Capabilities

- `autobatch`: unattended selection and implementation of OpenSpec changes with one review pull
  request per change, an owner `/approve` command, a monitored feedback loop, and a batched release
  pull request.

### Modified Capabilities

None. The change adds a bundle and a row to the existing composition contract; it changes no
requirement of `portable-setup`, `workflows`, `review-approval`, or `session-retro`.

## Impact

- New package `packages/plugin-autobatch`, its fragment, tests, and the setup dependency and disabled
  row in `packages/setup`.
- New `docs/autobatch.md` page and a `docs/plugins.md` row.
- No change to `.github/workflows/release.yml`, the review engine, the archive gate, or the release
  procedure; the process calls the existing commands.
- The owner keeps the two publication acts: the `/approve` comment on a change PR and the merge of
  the release PR.
