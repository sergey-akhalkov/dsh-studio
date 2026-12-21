# Proposal

## Why

Releasing dsh-studio currently requires the owner to collect changes, select a version, prepare the repository, run the release checks, and push a release commit. The existing CI pipeline already publishes the resulting release and closes completed issues. Automating the preparation and initiation of that pipeline removes the remaining routine manual work.

The `add-backlog-automation` change provides the scheduling, GitHub App identity, isolated checkout, locking, and monitoring infrastructure needed for daily releases. Its existing release planning covers automation implementation pull requests and leaves publication to the owner. A daily release needs to account for every change published to `main`, including work completed outside backlog automation.

This change depends on `add-backlog-automation`. Activation requires resolution of issue #55 and successful verification of the underlying automation infrastructure.

## What Changes

- Add an optional daily release task to backlog automation, disabled by default and scheduled for 06:15 UTC.
- Evaluate all changes between the last published stable release and the current remote `main`.
- Select patch or minor versions automatically and stop for owner review when a potentially breaking change requires a major version.
- Include documentation-only and internal-test-only changes in patch releases.
- Prepare and validate one release commit per daily run when eligible changes exist.
- Permit the GitHub App to push only the prepared and validated release commit directly to `main`.
- Produce human-readable release notes covering the changes and linking completed issues.
- Extend the existing release workflow to publish the prepared notes and retain responsibility for issue closure.
- Recover interrupted releases without duplicate version bumps, publications, comments, or escalations.
- Prevent competing release pull requests while daily release automation is enabled.
- Provide an explicit kill switch and a read-only planning mode before activation.

## Capabilities

### New Capabilities

- `daily-release`: Scheduled release planning, version selection, preparation, guarded publication, release notes, issue attribution, recovery, and monitoring through backlog automation.

### Modified Capabilities

- `plugin-market`: Automated releases publish the prepared tracked notes, while manual releases retain GitHub-generated notes and the `v2.0.0` migration note; existing releases remain unchanged on rerun.

The prerequisite `add-backlog-automation` change has no archived main specification yet. This change defines its additional registry, scheduling, and release coordination requirements under `daily-release`.

## Impact

- `packages/plugin-backlog` gains a release job kind, a release skill, a Host tool, and release monitoring responsibilities.
- Existing implementation release planning shares the daily release planner and respects exclusive ownership of release initiation.
- Repository release scripts share a consistent definition of completed issues.
- `.github/workflows/release.yml` consumes prepared release notes and supports recovery of partially published releases.
- Release notes become tracked artifacts for automated releases.
- Release documentation and backlog automation operating instructions describe activation, permissions, recovery, and rollback.
- The GitHub App receives narrowly scoped authority to initiate a release through a validated fast-forward push.
- The owner's designated single machine runs the daily scheduler and the complete local release gate.

Existing installations remain inactive until explicitly enabled. The setup continues to use one version across all packages and the existing GitHub Actions release pipeline.
