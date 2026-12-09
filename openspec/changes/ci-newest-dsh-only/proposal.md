# Proposal

## Why

CI validates the setup against the range floor, the runtime, and the newest published DSH version. The
floor and the runtime are both `0.2.2-rc.2`, so every run repeats the oldest prerelease and the matrix
spends a runner on it. The owner asked that only the newest stable or rc version be considered.

## What Changes

- The CI matrix SHALL select only the newest published DSH version satisfying `enginesDsh` (stable
  or rc; never alpha, beta, or another prerelease identifier).
- The range floor and the repository runtime SHALL NOT add matrix entries.
- A failed published-version lookup SHALL fail the versions job instead of falling back to a floor +
  runtime matrix.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `portable-setup` changes "Compatibility declaration and release gate" to validate only the newest
  published DSH version satisfying the range.

## Impact

`scripts/ci-versions.ts`, `scripts/test/ci-versions.test.ts`, `AGENTS.md`, `docs/contributing.md`,
`docs/releasing.md`, and the `portable-setup` delta spec.
