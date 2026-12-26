# Spec Delta

## ADDED Requirements

### Requirement: Pinned third-party bundles in development

The development runner SHALL install and select every commit-pinned git bundle declared in
`dsh.json` → `installBundles.git` in the isolated development profile, even when the Desktop profile
is stale or lacks it. Pinned bundles SHALL appear before the requested workspace target, which MUST
remain last. A pinned entry SHALL replace a stale Desktop pin of the same package and MUST NOT be
removed by later Desktop-authoritative reconciliation. The live home and Desktop profile MUST NOT be
written.

#### Scenario: Default setup with a stale Desktop profile

- **WHEN** `pnpm dev` runs in setup mode and Desktop lacks or has a stale pin for a bundle declared in `dsh.json`
- **THEN** the isolated development profile installs and selects the declared pinned bundle before the setup bundle

#### Scenario: Next start preserves the pinned bundle

- **WHEN** the development runner starts again with the same pinned declaration and a Desktop profile that still lacks it
- **THEN** the pinned dependency and selection remain, and are not reported or removed as development-only drift

#### Scenario: No Desktop profile

- **WHEN** the live home has no Desktop profile
- **THEN** the existing development selections are kept and the pinned bundles are inserted before the requested target

### Requirement: Optional pinned fetch failure

When a declared pinned bundle is not recorded in the development or Desktop manifest and its
install fails, the development runner MUST log a warning and continue with the other bundles and the
requested workspace target.

#### Scenario: Offline development start

- **WHEN** a pinned bundle is absent and its fetch fails while offline
- **THEN** the runner warns and starts the host with the remaining available bundles
