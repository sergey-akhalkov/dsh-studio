# dev-loop Specification

## Purpose
Lets a contributor see a plugin change in a running Harness without a release, an install, or a Desktop
relaunch: one command owns a dedicated development profile, the repository's build watcher, and the Web
host it starts.

## Requirements

### Requirement: Development host command

The repository SHALL provide one development command that prepares a dedicated profile under a
dedicated development Harness home, starts the Web host for it, and runs the existing build watcher
alongside it, so a saved source file reaches a running page without a manual install step. The
command MUST print the page URL and keep running until it is interrupted or the host exits.

#### Scenario: Setup mode by default

- **WHEN** a contributor starts the command with no mode argument
- **THEN** the development profile links the workspace setup bundle, the vendored setup tree is refreshed
  before the host starts, and the composed profile selects the setup bundle and no individual workspace
  plugin bundle

#### Scenario: Single-plugin mode

- **WHEN** a contributor starts the command with `--plugin <name>` naming a workspace plugin package
- **THEN** the development profile links that package only, refreshes no vendored tree, and the host
  serves that plugin's rows

#### Scenario: Existing profile is reused

- **WHEN** the development profile already exists and the contributor starts the command without
  `--refresh`
- **THEN** the command keeps the existing profile, reconciles only the development selections and the
  module-watch entry it manages, and preserves every other profile entry, without replacing the profile
  from the shipped template

#### Scenario: Mode switch without refresh

- **WHEN** a contributor switches between setup mode and plugin mode, or from one plugin package to
  another, without `--refresh`
- **THEN** exactly the requested development selection is present, the previously selected development
  bundle and its module-watch entry are gone, and no bundle is mounted twice

#### Scenario: Explicit refresh

- **WHEN** a contributor starts the command with `--refresh`
- **THEN** the development profile is recreated from the shipped `web` template before the host starts,
  and a profile that is replaced this way is named in the command output

#### Scenario: Unknown plugin package

- **WHEN** `--plugin <name>` names no workspace plugin package
- **THEN** the command fails before starting the host or the watcher, and its error names the requested
  name and the workspace packages that are accepted

### Requirement: Development profile isolation

The command SHALL run the development host in a dedicated Harness home selected independently from
the live home. Without an override the development home MUST be the resolved live home with a `-dev`
suffix; a non-empty `DSH_DEV_HOME` MUST select it explicitly. The command MUST refuse a development
home equal to the live home, inside the live home, or containing the live home.

The runner MUST NOT write the live Harness home or the `desktop` profile while preparing the
development profile; it MAY read the live home and Desktop profile to copy settings into the
development home. The separate Windows Hindsight-only provisioning phase keeps its existing
machine-level live-home target and skips when the runtime is already healthy. A host child MUST
receive `DSH_HOME` pointing at the development home and MUST NOT inherit `DSH_PROFILE` or
`DSH_PROFILE_DIR` from the caller. A generated CLI command-line shim MUST live under the development
home, never the live home.

#### Scenario: Live home untouched

- **WHEN** the command runs while a live Harness home and Desktop profile exist
- **THEN** the live home's files, the Desktop profile manifest, patch, and dependencies are unchanged,
  and only the development home is written by the runner

#### Scenario: Default development home

- **WHEN** `DSH_HOME` is set to a live home and `DSH_DEV_HOME` is unset or blank
- **THEN** the development host runs with `DSH_HOME` set to the resolved live home path plus `-dev`

#### Scenario: Explicit development home

- **WHEN** `DSH_DEV_HOME` holds a non-empty path
- **THEN** the development host runs with that resolved path as `DSH_HOME`

#### Scenario: Unsafe development home

- **WHEN** the chosen development home equals the live home, lies inside the live home, or contains
  the live home
- **THEN** the command fails before starting the host or watcher and changes no profile

#### Scenario: Caller profile markers do not leak

- **WHEN** the caller environment contains `DSH_PROFILE` or `DSH_PROFILE_DIR` from a running Desktop
  or other profile
- **THEN** the host child receives the development home and no inherited profile name or directory

#### Scenario: Live home settings are copied every start

- **WHEN** the live home has root settings, skills, a Desktop profile, or a Desktop patch that changed
  since the previous launch
- **THEN** the current root settings and profile configuration are copied into the development home,
  the Desktop bundle selection and non-managed dependencies are mirrored into the development
  profile, and the Desktop patch is the base of the development patch after removing or adding only
  the owned `hmr` entry

#### Scenario: No session or runtime state is copied

- **WHEN** the live home contains sessions, storages, attachments, caches, logs, plugin state files,
  or profile `node_modules` and `.plugin-manager` directories
- **THEN** none of those entries are copied into the development home, the Desktop sessions do not
  appear in the Web page, and state the development host creates under its own home persists across
  later `pnpm dev` launches

#### Scenario: Old development profile is not reused

- **WHEN** an earlier version left a `dev` profile in the live home
- **THEN** the new command uses its dedicated development home, leaves the old profile untouched, and
  imports none of its session data

### Requirement: Live apply of a linked package

A rebuild SHALL reach the running Harness without a release, install, or Desktop relaunch. The Client half MUST reach an open page through the Web transport without navigation. The command SHALL defer Host recomposition while it observes a live review in its checkout, then apply the latest pending Host output once in place. It SHALL restart only its own host child if the trigger cannot be written and a fresh check finds no live review.

#### Scenario: Client half swaps without navigation

- **WHEN** a Client source edit rewrites the linked package's Client bundle
- **THEN** the open page replaces the plugin bundle without a reload, and page state outside that plugin
  survives

#### Scenario: Host half applies in place

- **WHEN** a Host source edit rewrites the linked package's Host entry and no review is live in the checkout
- **THEN** the running Host re-applies the changed plugin through a profile recomposition, the session
  survives, and the command reports no restart

#### Scenario: Failed replacement stays inactive

- **WHEN** a rebuilt plugin fails to import or start
- **THEN** the plugin stays inactive until a later rebuild succeeds, the host and the watcher keep
  running, and the next recomposition after the repair starts it again

#### Scenario: Concurrent reviews defer one Host update

- **WHEN** Host rebuilds arrive while any `task-review`, `spec-review`, or `integration-review` in the checkout is `running` or `blocked`, including in another session
- **THEN** the command reports deferral, writes no rebuild trigger, and neither replaces the Host module through a managed watch nor restarts its host child

#### Scenario: Mixed rebuild preserves Client feedback

- **WHEN** a rebuild changes both halves during a live review in setup or single-plugin mode
- **THEN** the open page receives the Client update without navigation while the running Host continues to serve the previous Host behavior

#### Scenario: Quiet checkout drains the latest Host output

- **WHEN** the last live review leaves `running` or `blocked` after several rebuilds and no further artifact changes
- **THEN** the command automatically triggers one recomposition using the latest Host output and reports the apply

#### Scenario: Other workflow activity permits immediate apply

- **WHEN** a Host rebuild occurs and the checkout has no runs directory, or its only records are unrelated workflows such as `verify`, foreign-workspace runs, or reviews marked `completed`, `failed`, `cancelled`, or `interrupted`
- **THEN** the command follows its normal in-place apply path

#### Scenario: Review state cannot be read

- **WHEN** a Host update is pending and the command cannot determine review activity from an existing run file or directory
- **THEN** it reports the read problem, retains the update, and retries without triggering recomposition or restarting the host child

#### Scenario: Review starts before restart fallback

- **WHEN** the recomposition trigger cannot be written and a fresh check finds a live review
- **THEN** the command retains the pending Host update and defers the owned-child restart while that review is live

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

### Requirement: Shutdown without orphans

The command SHALL terminate each build-watcher and host tree it started while that tree's root is still
alive, and MUST report a tree whose root exited before cleanup as unconfirmed rather than guess at its
descendants. It MUST NOT terminate a process whose identity was not established at launch, including a
process that holds the page port.

#### Scenario: Interrupt

- **WHEN** the contributor interrupts the command
- **THEN** the host and the watcher trees are terminated while their roots are alive, the page port is
  free, and the command exits with a status that reports the interruption

#### Scenario: Host exits on its own

- **WHEN** the host process exits without an interrupt
- **THEN** the watcher tree is terminated while its root is alive, the host's exit status is reported, the
  command states that the host tree could not be confirmed terminated, and it exits non-zero unless the
  exit was requested by the command itself

#### Scenario: Foreign listener survives

- **WHEN** a process the command did not start holds or takes the page port
- **THEN** that process is not terminated, and the command reports only the outcomes of the trees it owns

### Requirement: Legacy row targets refused in the development profile

The development command SHALL inspect the patch it would write before it writes it or starts the host.
When a Desktop profile exists, that source is the Desktop profile's current patch (or an empty patch
when the file is absent); otherwise it is the existing development patch or shipped template. A
`dsh-setup-*` row id with a current `dsh-studio-*` counterpart MUST stop the command before the host or
watcher starts and name each stale id and retarget. The command MUST NOT rewrite the Desktop patch or
remove user entries from it. A retired id with no counterpart stays a no-op.

#### Scenario: Stale Desktop patch

- **WHEN** the Desktop patch contains a `dsh-setup-hindsight` entry that disables Hindsight
- **THEN** the command stops before writing the development patch or starting the host, names the
  stale id and the `dsh-studio-hindsight` retarget, and leaves the Desktop files unchanged

#### Scenario: Reused development patch is replaced

- **WHEN** a reused development patch carries a legacy row target while the Desktop patch is clean
- **THEN** the command replaces the development patch from the clean Desktop source, starts the host,
  and the stale development-only entry is absent

#### Scenario: Fallback without a Desktop profile

- **WHEN** no Desktop profile exists and the existing development patch or template carries a stale
  first-party row id with a current counterpart
- **THEN** the command stops with the same retarget instruction and preserves the source patch

#### Scenario: Retired id does not block

- **WHEN** the effective patch carries only retired ids with no current counterpart, such as
  `dsh-setup-serena` or a removed desktop automation guidance id
- **THEN** the command proceeds, copies those patch entries verbatim, and reports no retarget for them

#### Scenario: Clean profile unchanged

- **WHEN** the effective patch carries no stale first-party row id
- **THEN** the command keeps the reconcile, mirror, and settings-copy behavior

### Requirement: Retired first-party packages are managed

The development command SHALL manage the retired `@dsh-setup/plugin-delegation-rules` package and both scope identities of the retired desktop automation guidance package. Reconciliation MUST remove their dependencies and selections from a reused development profile. The Desktop mirror MUST omit them. Unrelated user bundles and dependencies from Desktop MUST be preserved, and no retired plugin runtime may mount.

#### Scenario: Reused dev profile with the retired plugin

- **WHEN** a reused development profile selects or depends on `@dsh-setup/plugin-delegation-rules`
- **THEN** the command removes it, keeps the unrelated Desktop bundles and dependencies, and links the requested development selection

#### Scenario: Legacy Desktop with the retired plugin

- **WHEN** the Desktop mirror contains `@dsh-setup/plugin-delegation-rules` and unrelated user bundles
- **THEN** the mirrored selection omits the retired plugin and keeps the unrelated user bundles

#### Scenario: Reused profile with retired desktop guidance

- **WHEN** a reused development profile records the retired desktop automation guidance package under `@dsh-studio/`, `@dsh-setup/`, or both, as a dependency, a bundle selection, or both
- **THEN** reconciliation removes every recorded retired package identity, preserves unrelated Desktop dependencies and selections, and links the requested development package

#### Scenario: Desktop mirror with retired desktop guidance

- **WHEN** the Desktop manifest or the reused development selection contains either identity of the retired desktop automation guidance package
- **THEN** the mirror omits both identities from its installation plan and bundle selection, preserves unrelated bundles including any independently selected Computer use bundle, and leaves Desktop unchanged

#### Scenario: Retired guidance requested directly

- **WHEN** a contributor requests the removed desktop automation plugin through `--plugin`
- **THEN** the development command rejects it as an unknown workspace plugin before starting the host or watcher
