# Proposal

## Why

The setup pins third-party upstreams in many owning documents, and the dependency dashboard only hands an
ordered update plan to a session. Checking the whole inventory daily, applying the supported procedures,
running the repository gates, and opening one reviewable pull request is still manual, so pins drift and a
routine update arrives late or in an unreviewable batch. The backlog automation already owns the registry,
GitHub App identity, dedicated checkout, lock, monitor, and board; one more job closes the gap without a
second automation system.

## What Changes

- Add the `dependency-update-automation` capability: one daily backlog job of the new kind
  `dependency-update`, shipped disabled by default with the rrule `DTSTART:20260101T000000Z` +
  `RRULE:FREQ=DAILY` and cap 1.
- Extend the job registry beside the supported `release` kind, the monitor, and the owner board with the
  dependency update job and the `automation/dependencies/<date>` pull-request type.
- Add a shared read-only dependency check that takes a checkout root and an inventory, so the dashboard keeps
  its installed-inventory route and the job reads the inventory from the fetched target tree.
- Cover every row of the committed inventory with one Host-owned update procedure. Repository-effect rows
  update the owning document, the inventory, the lockfile only where that row manages it, and generated
  output; machine-effect rows run their documented exact command only for a confirmed allowed target, while
  documentation-only rows and the running DeepSeek Harness application stay owner actions.
- Open at most one aggregated app-authored pull request with the configured `automation` and
  `dependencies-updates` label defaults, only after the local generation, build, test, repository,
  composition, and installer gates pass. The shared setup version is not bumped.
- Let the existing monitor merge the dependency pull request after the owner's APPROVED review on the presented
  head and green CI, rebinding a refreshed head to intact evidence under the checkout lock; a dependency merge
  never opens a managed release pull request by itself and is classified by the shared planner as compatible
  maintenance for a patch.
- Reuse the existing GitHub App token, dedicated automation checkout, checkout lock, lease, and report state.
- Amend the `backlog-automation` delta for the fifth job kind, the third pull-request type, and the board row.
  That delta is applied after `add-backlog-automation`, whose capability is not yet in the main specs.

## Capabilities

### New Capabilities

- `dependency-update-automation`: the daily dependency job, its inventory coverage and per-row procedures,
  admissible-only selection, the publication gate, the aggregated labelled pull request, the monitor merge
  boundary, the release boundary, state, and preflight.

### Modified Capabilities

- `dependencies-dashboard`: a reusable read-only check contract over a given checkout root and inventory; the
  dashboard's installed-inventory route and read-only behavior stay unchanged.
- `backlog-automation`: the job registry accepts the `dependency-update` kind; the monitor inspects the
  dependency pull-request type; the owner board lists it. This delta is applied after the parent change syncs.

## Impact

- `packages/plugin-backlog`: registry kinds and defaults, preflight label check, dependency Host tool, monitor
  branch type, board row, one skill, tests.
- `packages/plugin-dependencies`: a reusable check export and its tests; the existing route and dashboard
  behavior are unchanged.
- `packages/setup`: regenerated vendor output and the new skill registration; the backlog row stays disabled.
- `docs/plugins.md`: the new job, its label, schedule, and merge rule.
- No release, no version bump, no new external service or credential. `add-backlog-automation` remains a
  prerequisite for syncing the `backlog-automation` delta.
