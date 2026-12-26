# Spec Delta

## MODIFIED Requirements

### Requirement: Harness CLI resolution

The command SHALL resolve the Harness CLI in one fixed order and print it before starting: `DSH_CLI` when
it holds a non-empty value, used verbatim; otherwise an installed Harness command line when one is found;
otherwise `pnpm dlx @deepseek-ai/dsh@<version>` for the newest published stable or rc release satisfying
the open `enginesDsh` floor in `dsh.json`. Alpha and beta prereleases MUST NOT be selected. The registry
SHALL be consulted only for the download fallback. A lookup or selection failure is an unresolvable CLI:
it MUST fail before the profile is changed, with an error naming the override and the locally installed
command line.

#### Scenario: Override wins

- **WHEN** `DSH_CLI` holds a non-empty value
- **THEN** the command runs that exact command line for every Harness invocation and runs no package
  download for it

#### Scenario: Empty override is unset

- **WHEN** `DSH_CLI` is empty or whitespace
- **THEN** the command treats it as unset and continues with the next resolution source

#### Scenario: Installed command line wins over the download form

- **WHEN** no override is set and a locally installed Harness command line is available
- **THEN** the command runs that command line and downloads nothing, even when its version differs from
  the synced `dsh.json` baseline or a newer published release

#### Scenario: Download fallback

- **WHEN** no override is set and no installed Harness command line is available
- **THEN** the command uses the newest published stable or rc release satisfying the open `enginesDsh`
  floor in the download form, ignoring newer alpha and beta prereleases

#### Scenario: Registry unavailable for the fallback

- **WHEN** the download fallback is needed and the published-version lookup fails
- **THEN** the command fails before creating or changing the development profile and names `DSH_CLI`
  and the locally installed command line as remedies

#### Scenario: Unresolvable CLI

- **WHEN** the resolved CLI cannot run
- **THEN** the command exits non-zero before creating or changing the development profile, and the error
  names `DSH_CLI` and the locally installed command line as remedies

## ADDED Requirements

### Requirement: Default DSH baseline sync

The repository's default `dev`, `build`, `build:watch`, `typecheck`, and `test` scripts SHALL run
`scripts/update-dsh.ts` first. It SHALL resolve the newest published stable or rc release inside the
open `enginesDsh` floor, rewrite every owning DSH, Cordis, and Node pin plus the baseline and open
floor, then install, build, and regenerate. Alpha and beta MUST NOT be selected. An up-to-date tree
MUST NOT be rewritten; a failed sync MUST stop the gated command.

#### Scenario: Newer DSH release is synced by default

- **WHEN** a newer stable or rc DSH release is published and `pnpm dev` or `pnpm dsh:update` runs
- **THEN** the baseline, open compatibility floor, companion ranges, plugin manifests, lockfile, built
  output, and vendored setup are updated before the host starts or the command succeeds

#### Scenario: Up-to-date DSH baseline

- **WHEN** the pinned baseline already matches the newest published stable or rc release
- **THEN** the sync rewrites no source manifest and is a no-op

### Requirement: Automatic sync hook behavior

Automatic hooks SHALL skip when `CI=true` or `DSH_SKIP_UPDATE=1`. When the registry is unreachable,
an automatic hook SHALL warn and keep the pinned baseline so the gated command can continue; explicit
`pnpm dsh:update` SHALL fail with the lookup error.

#### Scenario: CI keeps the committed baseline

- **WHEN** a default hook runs with `CI=true` or `DSH_SKIP_UPDATE=1`
- **THEN** the hook exits without querying the registry or rewriting the tree

#### Scenario: Offline automatic hook

- **WHEN** a default hook cannot read the registry but the pinned baseline is usable
- **THEN** it warns and the gated command continues with the pinned baseline; an explicit
  `pnpm dsh:update` fails with the lookup error
