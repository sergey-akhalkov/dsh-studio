# portable-setup Specification

## Purpose

Defines how a single installable bundle and one installer command reproduce a complete personal DeepSeek Harness setup on another machine or for another developer, without hand-editing profiles, without a routine of manual toggles, and without swallowing machine-local ownership.

## Requirements

### Requirement: Single-bundle installation

The repository SHALL publish one setup bundle that, when installed through the native DSH bundle mechanism, composes the full personal setup. Installing it MUST NOT require manual edits to the profile manifest or its patch file.

#### Scenario: Install from a configured market index

- **WHEN** a user installs the setup bundle from a market index in the Discover tab
- **THEN** DSH installs the bundle's dependency packages, selects the bundle, applies its patch, and the running profile contains the setup's rows.

#### Scenario: Install from a commit-pinned git specification

- **WHEN** a user installs the setup bundle by a commit-pinned git spec without any market index
- **THEN** DSH produces the same composed profile rows as the index installation.

#### Scenario: Install with the one-command installer

- **WHEN** a user runs the documented installer command on a new machine
- **THEN** the installer enables the documented shipped bundles, installs the setup bundle, and the composed profile contains the setup rows and owner defaults.

### Requirement: One-command installation

The repository SHALL ship a single installer command that reproduces the complete setup on a prepared machine: enable the documented shipped bundles through the profile's native bundle selection, install any registry bundles declared in `dsh.json` through the native plugin manager, install the setup bundle at a pinned release, verify the result, and restart DeepSeek Harness. `README.md` SHALL document that command as one PowerShell pipeline, and running it MUST NOT terminate the caller's session.

#### Scenario: Fresh machine

- **WHEN** a user runs the installer on a machine where DeepSeek Harness has been started once and quit
- **THEN** the profile selects every documented bundle and the setup bundle, the setup bundle is last in the selection, and the composed profile contains every plugin row and owner default.

#### Scenario: Running application

- **WHEN** the installer starts while DeepSeek Harness is running
- **THEN** it closes the application before writing the profile and starts it again after installation, unless the user passed the option that forbids stopping it.

#### Scenario: Missing profile

- **WHEN** the target profile does not exist
- **THEN** the installer stops with an instruction to start DeepSeek Harness once so that the profile is created.

#### Scenario: Documented one-line form

- **WHEN** a user runs the documented single-pipeline command in an ordinary PowerShell window with no options
- **THEN** the installer runs its default installation and returns to the same window, which stays open with the run's exit status

#### Scenario: Failed run keeps the session

- **WHEN** the documented single-pipeline command stops on a failed precondition
- **THEN** it reports the cause, leaves the caller's window usable, and reports a non-zero exit status to a non-interactive caller

#### Scenario: Checkout directory is not a source

- **WHEN** the documented single-pipeline command runs from a directory that happens to contain a repository checkout
- **THEN** it installs the resolved release rather than that checkout

### Requirement: Installer leaves user-owned state untouched

The installer MUST NOT modify the profile's own patch file or its non-bundle settings. It MUST keep a profile-manifest backup before changing anything and MUST be safe to rerun.

#### Scenario: Rerun

- **WHEN** the installer runs again on an already configured profile
- **THEN** the bundle selection and the profile patch are unchanged and no package is installed twice.

#### Scenario: Profile patch is user-owned

- **WHEN** the installer enables bundles and installs the setup
- **THEN** the profile's `cordis.patch.yml` is byte-identical to before the run.

### Requirement: Non-destructive owner-profile verification

The repository SHALL provide a dogfood command that verifies installation on a throwaway Desktop copy without writing the live profile, disturbing another Harness home, or stopping or restarting the Harness. The installer MUST refuse to close the Harness hosting the calling shell. Dogfood MUST refuse legacy copies, copy retained archives before composition, and preserve effective owner settings except for missing explicitly retired rows. For a surviving owner-patched row that specifies only `disabled` on `dsh-studio-observability`, dogfood SHALL preserve the owner's flag while allowing the inherited non-owner `config` to change; every other surviving owner-patched row keeps strict comparison, and when the owner explicitly sets `config`, dogfood SHALL compare that config strictly.

#### Scenario: Dogfood on the owner's machine

- **WHEN** a developer runs the documented dogfood command from a shell hosted by the running Harness and the copied profile depends on or selects no legacy bundle
- **THEN** the installer runs against a throwaway copy of the profile, the composed copy shows the setup rows and defaults effective, every active owner-patched row keeps its effective config, the explicitly retired rows may be absent, and the live profile's files are byte-identical afterwards

#### Scenario: Live install from a hosted shell

- **WHEN** the installer is asked to target the `desktop` profile from a shell hosted by the running Harness
- **THEN** it stops before changing anything and points to the external-PowerShell and dogfood alternatives

#### Scenario: Retired adapter row override

- **WHEN** the owner's profile patch still targets a retired first-party static MCP adapter row such as `dsh-setup-nuphus-mcp`, and the installed composition omits that row
- **THEN** the dogfood preservation check reports the intended retirement, does not fail for the missing retired row, and still fails when an active owner-patched row disappears

#### Scenario: Retired lazy MCP row override

- **WHEN** the owner's profile patch still targets `dsh-setup-mcp-lazy` or `dsh-studio-mcp-lazy`, and the installed composition omits that row
- **THEN** the dogfood preservation check reports the intended retirement and does not fail for the missing retired row

#### Scenario: Owner-only disabled inherits changed defaults

- **WHEN** the owner's profile patch sets only `disabled` on `dsh-studio-observability` and the inherited setup `config` changes in a setup update
- **THEN** dogfood preserves the owner's `disabled` flag, accepts the changed inherited `config`, and reports no owner-config change

#### Scenario: Explicit owner config remains strict

- **WHEN** the owner's profile patch explicitly sets `config` on an active owner-patched row and the effective config in the composed copy differs
- **THEN** dogfood still reports the owner-config change as a failure

#### Scenario: Retired desktop guidance override

- **WHEN** the copied profile patch targets the removed desktop automation guidance row under its legacy or current identity and no independently selected standalone bundle provides that row, so it is absent after installation or absent from both compositions
- **THEN** the run accepts the missing retired row, reports its retirement, and leaves the profile patch unchanged

#### Scenario: Independently selected standalone still provides its row

- **WHEN** the target profile still records an independently installed standalone desktop automation bundle in its selection and dependency and that bundle provides its row
- **THEN** the setup neither removes the selection or dependency nor treats the existing row as a missing retired row, and the row remains user-owned until the user removes the standalone dependency and selection

#### Scenario: Surviving retired row changes

- **WHEN** an explicitly retired owner-patched row remains in both compositions and its effective owner configuration changes
- **THEN** the preservation check reports the change under the same comparison rules as any surviving owner-patched row

#### Scenario: Migrated profile keeps the orphaned delegation row

- **WHEN** the migrated owner profile's patch retains the inert `dsh-setup-delegation-rules` entry and an active owner-patched row is missing from the composed copy
- **THEN** the run accepts the orphaned entry as intended retirement and still fails for the missing active row

#### Scenario: Both retired overrides accepted

- **WHEN** the migrated owner profile's patch retains a retired adapter or guidance override and the orphaned `dsh-setup-delegation-rules` entry while every active owner-patched row keeps its effective config
- **THEN** the run accepts both retired overrides and reports no failure for either

#### Scenario: Removed goal rows accepted as retired, active current row still required

- **WHEN** the owner profile's patch still targets `dsh-setup-goal-continuity` or the removed `dsh-studio-goal-continuity`, the composed copy has neither row, and every active owner-patched row including `dsh-studio-goal-loop` keeps its effective config
- **THEN** the dogfood check accepts those retired rows, warns when the legacy `dsh-setup-goal-continuity` row is present that its owner config is not migrated automatically, and still fails when an active owner-patched row disappears

#### Scenario: Packed installation copied

- **WHEN** the migrated owner profile records a profile-local retained archive and the dogfood copy is composed with a fresh package store
- **THEN** the archive exists at the same relative path in the throwaway profile and the baseline composition resolves it

#### Scenario: Legacy owner profile refused

- **WHEN** the copied Desktop profile still depends on or selects the legacy setup or a standalone `@dsh-setup/plugin-*` bundle
- **THEN** the command stops before composing or installing, names the legacy bundles, points to the copy-only migration rehearsal, and leaves the copied and live profile files unchanged

### Requirement: Dependency-contained plugins

The setup bundle MUST declare every repository plugin package its patch mounts as a dependency, so one installation provides all plugin code. A configuration-only adapter row MAY mount a Harness-provided package, which MUST NOT be duplicated as a dependency. Read-only reviewer preset declarations MAY name Harness-provided packages without dependencies. Stable validation MUST enforce this containment; prerelease release-only CI MAY publish without that check.

#### Scenario: Fresh profile

- **WHEN** the setup bundle is installed into a profile that declares none of the plugin packages
- **THEN** every plugin module referenced by the setup patch resolves and mounts.

#### Scenario: Missing dependency detection

- **WHEN** stable release validation finds a plugin row in the setup patch whose repository package is absent from the setup bundle's dependencies
- **THEN** validation fails before publication.

#### Scenario: Self-contained git installation

- **WHEN** the setup bundle is installed from its commit-pinned git spec
- **THEN** every declared plugin package's code arrives with that single installation, without a registry lookup or an additional install step.

#### Scenario: Harness-provided adapter target

- **WHEN** the setup patch contains a configuration-only adapter row that names a package shipped with the Harness
- **THEN** the setup manifest does not declare that package as a dependency, and the row resolves from the Harness installation without a second copy.

#### Scenario: Harness-provided preset declaration

- **WHEN** the setup patch contains a `preset-goal-validator` declaration that names `@deepseek-ai/dsh-agent-preset` and Harness-provided read-only tool plugins
- **THEN** the setup manifest does not declare those Harness packages as dependencies, the declaration mounts, and the goal-loop validator scope applies the read-only allowlist

#### Scenario: Prerelease skips dependency validation

- **WHEN** an alpha or RC release uses release-only CI
- **THEN** missing-dependency validation does not run before publication
- **AND** the package manifests still declare repository plugin dependencies

### Requirement: Generated composition patch

The setup bundle's patch MUST be generated from per-plugin composition fragments, and the committed patch MUST be reproducible from them. Stable validation MUST fail when the committed patch differs from the generated result. Alpha and RC release-only CI MAY publish without that validation.

#### Scenario: Regeneration

- **WHEN** a plugin composition fragment changes
- **THEN** the generator updates the setup patch, and stable validation reports a non-reproducible patch until the committed file is regenerated

#### Scenario: Prerelease preserves committed patch

- **WHEN** an alpha or RC release publishes after release-only CI
- **THEN** generation drift is not checked in CI
- **AND** the committed composition patch remains the distribution input

### Requirement: Scoped patch entries

The setup patch SHALL insert only rows contributed by the setup and SHALL override shipped rows
only for explicit defaults. An explicit default MAY target a row the setup itself inserts, including
setting `disabled: true`; a configuration override MUST restate the complete configuration the target
row requires, while a disable override carries no configuration. The setup MUST NOT re-implement a
shipped bundle's rows or alter the profile's bundle selection list, and the profile's own patch MUST
remain the final authority over every setup override.

#### Scenario: Shipped bundle change

- **WHEN** the setup patch does not mention a shipped row
- **THEN** that row remains governed by the shipped bundle layer and its configuration is unchanged

#### Scenario: Setup row default

- **WHEN** an explicit default targets a row the setup inserts and sets its configuration or disables it
- **THEN** the generated setup patch applies the override to the row (a setup-row disable is part of its insert entry), and the composed profile shows it

#### Scenario: Profile override of a setup default

- **WHEN** the profile patch restates or re-enables a row the setup also configures
- **THEN** the profile value is effective and the setup default does not override it

#### Scenario: Bundle selection preserved

- **WHEN** the setup bundle is installed
- **THEN** the profile's `dsh.profile.bundles` list is unchanged except for the appended setup bundle

### Requirement: Experimental bundle prerequisites documented

`README.md` SHALL list every shipped optional bundle the setup expects and name the Plugins toggle that enables it. The setup bundle's patch MUST NOT duplicate shipped experimental rows. The one-command installer SHALL select exactly the documented bundle names, using the same profile selection the toggles update, and MUST NOT rewrite those bundles' rows.

#### Scenario: New machine guidance

- **WHEN** a user sets up a new machine by following `README.md`
- **THEN** the documented installer command or the listed toggles, index source, and install step produce the expected capability set.

#### Scenario: Manual and installer paths agree

- **WHEN** a user compares the bundles selected by the installer with the toggles the guide lists
- **THEN** both name the same bundles in the same configuration.

#### Scenario: Setup alone stays pure

- **WHEN** the setup bundle is installed without the installer
- **THEN** it adds no shipped bundle to the profile selection and duplicates no shipped row.

### Requirement: Prebuilt distribution

Packages installed from git SHALL include built runtime files generated from the tagged source and committed to it. No published package may require an install-time build script for normal installation. A stable release SHALL rebuild and reject differences from committed runtime; an alpha or RC MAY publish its committed runtime through release-only CI without rebuilding.

#### Scenario: Git installation without build approval

- **WHEN** a user installs the setup bundle or a plugin package from a commit-pinned git spec
- **THEN** no build step requires approval and no `allowBuilds` entry is necessary.

#### Scenario: Reproducible published runtime

- **WHEN** a stable release rebuilds the published packages from the tagged source
- **THEN** the rebuilt runtime files match the committed files, and a difference blocks the release.

#### Scenario: Prerelease publishes committed runtime

- **WHEN** an alpha or RC release uses release-only CI and publishes its committed packages
- **THEN** CI does not rebuild them
- **AND** installation from their commit-pinned source still needs no build script

#### Scenario: Build-script rejection

- **WHEN** a published package manifest declares a `prepare` or install-time build script
- **THEN** stable release validation fails.

### Requirement: Compatibility declaration and release gate

Every published package SHALL declare an `engines.dsh` range covering supported DSH versions, with an
open floor (no upper ceiling) so newer DSH versions need no package release. That range MUST be the
installer's only version allowlist; the repository MUST NOT keep a separate exact-version list. The
installer SHALL accept every DSH version at or above the floor and MUST reject every version below it
before changing anything, naming the range and the next action. Stable releases MUST pass composition
and throwaway-installer exercises for the newest published DSH version satisfying the range, whether
stable or rc; alpha and RC keep the range and installer enforcement without those CI exercises. The
floor and runtime MUST NOT add matrix entries. Registry lookup failure MUST block stable validation,
naming the unavailable lookup instead of falling back to a lower-bound matrix.

#### Scenario: Unsupported runtime

- **WHEN** a user installs a package on a DSH version outside its `engines.dsh` range
- **THEN** DSH refuses the installation and reports the unmet requirement

#### Scenario: Composition validation

- **WHEN** a stable release candidate is validated
- **THEN** the DSH CLI composes a temporary profile with the setup bundle installed and the check passes for the newest published matching version, and the installer passes its throwaway-profile exercise on it

#### Scenario: Installer preflight

- **WHEN** the installer runs on a DSH version outside the range
- **THEN** it reports the range and the next action and changes nothing

#### Scenario: In-range prerelease accepted

- **WHEN** the installed DSH version satisfies `engines.dsh` but was never named in a version list
- **THEN** the installer reports the version and proceeds with the installation

#### Scenario: Below the floor rejected

- **WHEN** the installed DSH version sorts below the range's lower bound (for example `0.2.1-rc.2`)
- **THEN** the installer reports the range and the next action and changes nothing

#### Scenario: Newer than the floor accepted

- **WHEN** the installed DSH version is newer than the declared open floor and not excluded by any
  explicit clause in `engines.dsh`
- **THEN** the installer reports the version and proceeds with the installation

#### Scenario: Release gate follows the range

- **WHEN** a newly published DSH version satisfies the range
- **THEN** the next stable release validation tests it without a version-list edit, and the release is blocked unless it passes

#### Scenario: Registry unavailable during validation

- **WHEN** the published-version lookup fails during stable validation
- **THEN** the prepare job fails with the lookup error and stable publication is blocked until the newest version can be resolved

#### Scenario: Prerelease does not run compatibility exercises

- **WHEN** an alpha or RC release passes its release gate after release-only CI
- **THEN** publication does not require the DSH version lookup, composition exercise, or installer exercise
- **AND** its packages still declare `engines.dsh` and the installer still enforces that range

### Requirement: No secrets or machine data

The repository MUST NOT contain credentials, session data, machine-specific absolute paths, or copies of shared agent skills and instructions. Provenance-pinned third-party skill content shipped inside a plugin bundle is permitted: it arrives with the bundle, carries its upstream license, and is verified against a committed pin; user-owned skills and instructions under `~/.agents` and the workspace remain machine-local and are not shipped.

#### Scenario: Repository validation

- **WHEN** the validation workflow inspects repository content
- **THEN** it fails on credential files, session artifacts, or absolute machine paths in manifests and patches.

#### Scenario: Packaged third-party content

- **WHEN** the validation workflow inspects a vendored upstream skill and license that match their committed provenance record
- **THEN** it accepts them and does not treat them as user-owned machine data.

### Requirement: Update by rerunning the installer

Rerunning the documented install command SHALL update an existing `@dsh-studio/setup` installation to the newest stable setup version when no explicit version or commit spec is requested. Alpha and RC versions MUST NOT be selected by default; an explicit pin or commit spec MAY install a named prerelease. The installer MUST verify that the installed version equals the resolved version.

#### Scenario: Newer release available

- **WHEN** a newer stable release of `@dsh-studio/setup` is published and the user reruns the documented command on a profile that selects `@dsh-studio/setup`
- **THEN** the newer stable setup version is installed, the existing bundle selection keeps its order with the setup bundle last, and the run reports the installed version

#### Scenario: Newer prerelease ignored by default

- **WHEN** only a newer alpha or RC version of `@dsh-studio/setup` is published and the user runs the documented command without an explicit version or commit spec
- **THEN** the installer selects the newest stable version and does not upgrade to the prerelease

#### Scenario: Explicit prerelease pin

- **WHEN** the user passes an explicit version or commit-pinned git specification for an alpha or RC setup version
- **THEN** the installer installs that exact prerelease and verifies the installed version

#### Scenario: Refused 1.x rerun

- **WHEN** the user reruns the documented command on a 1.x profile that still selects `@dsh-setup/setup`
- **THEN** the run is refused as the legacy migration before changing any file, reports that removal and rerun are required, and does not treat the legacy profile as an update target
- **AND** legacy detection takes precedence even when the profile also selects `@dsh-studio/setup`, and installs or removes nothing during the run

#### Scenario: Already current

- **WHEN** the resolved stable version is already installed
- **THEN** the run changes no bundle selection and reports the installed version matching the resolved one

#### Scenario: Version mismatch after installation

- **WHEN** the installed setup version differs from the version the run resolved
- **THEN** the run fails the verification and names both versions

#### Scenario: Unresolvable release

- **WHEN** no stable market-index version and no stable release tag can be read
- **THEN** the run fails before changing the profile and names the override options for pinning a version or a package spec

### Requirement: Administrator desktop shortcut

The installer SHALL create or repair the fixed `DeepSeek Harness (Administrator)` shortcut on the current user's Desktop by default when the installed Desktop app can be resolved. The shortcut SHALL start the installed Desktop app through a Windows UAC elevation prompt.

#### Scenario: Default install

- **WHEN** a user runs the installer without shortcut-suppression options and the Desktop app is installed
- **THEN** the administrator shortcut is created on the Desktop and the run reports its name

### Requirement: Administrator shortcut skip and rerun safety

`-DryRun` and `-NoDesktopShortcut` SHALL skip the shortcut. A missing Desktop app SHALL be a warning rather than a failed installation. Shortcut creation MUST be idempotent and MUST NOT change the profile, its patch, or the app installation; the installer's existing setup-update behavior is unchanged.

#### Scenario: Intentional skip

- **WHEN** the installer runs with `-DryRun` or `-NoDesktopShortcut`
- **THEN** no shortcut is created and the run reports that the step was skipped

#### Scenario: Missing Desktop app

- **WHEN** the installer cannot resolve an installed Desktop app
- **THEN** it warns about the skipped shortcut, completes the profile installation, and does not fail

#### Scenario: Rerun

- **WHEN** the installer runs again with the same Desktop app
- **THEN** the shortcut is created or repaired without duplicating files, and the installer's normal setup update behavior is unchanged

#### Scenario: Repository validation

- **WHEN** the installer exercise or dogfood runs in the repository
- **THEN** it passes `-NoDesktopShortcut` and creates no shortcut on the runner or owner Desktop

### Requirement: Exact-pinned third-party runtime dependencies

A repository plugin package MAY declare an exact-pinned third-party runtime dependency. The setup manifest SHALL hoist it as a regular dependency, the profile installation SHALL fetch that exact version from the registry, and the repository MUST NOT vendor the package when it is self-contained. The dependency MUST be documented and MUST NOT duplicate a Harness-provided package.

#### Scenario: Fresh profile install

- **WHEN** the setup bundle is installed into a profile that does not yet contain the third-party package
- **THEN** the profile installation fetches the exact pinned version, the plugin row resolves, and no separate manual installation step is required

#### Scenario: No vendored copy

- **WHEN** the generated setup tree and manifest are inspected
- **THEN** the third-party package is absent from the vendored tree and present in the manifest at the exact pinned version

#### Scenario: Version drift

- **WHEN** repository validation finds a version range, a latest tag, or a version different from the recorded exact pin
- **THEN** validation fails

#### Scenario: Harness-provided package

- **WHEN** a configuration-only row mounts a package that the Harness installation provides
- **THEN** the setup does not declare that package as a dependency, exactly as the existing dependency-containment rule requires

### Requirement: Read-only validator preset

The setup patch SHALL include a `preset-goal-validator` declaration from the goal-loop fragment. The declaration SHALL expose only read-only tools and no write-capable tool. The goal-loop validator scope SHALL apply the validator-scoped allowlist through the validator child's own scope; inherited global mutation tools MUST be filtered. The preset SHALL NOT rely on the session sandbox. A profile MAY override it; the goal-loop validator scope still restricts any validator child with the `goal-validator` preset to read-only tools.

#### Scenario: Fresh installation

- **WHEN** the setup is installed into a profile with no preset override
- **THEN** the composed profile contains `preset-goal-validator`, the preset exposes only read-only tools, and the goal-loop validator scope applies the read-only allowlist to the child

#### Scenario: Inherited global tools

- **WHEN** `delegate`, `edit`, `write`, and `pwsh` are mounted globally in the profile
- **THEN** the validator child-scope allowlist exposes none of them

#### Scenario: Mutation attempt is denied

- **WHEN** the validator running under the preset attempts a mutation route
- **THEN** the tool is unknown or denied

#### Scenario: Sandbox independence

- **WHEN** the parent session has an explicit `danger-full-access` override
- **THEN** the validator's effective tool surface is still the read-only allowlist, because the allowlist and not the sandbox is the enforcement

#### Scenario: Profile override

- **WHEN** the profile patch overrides or disables `preset-goal-validator`
- **THEN** the profile declaration wins and the goal-loop validator scope still restricts any validator child with the `goal-validator` preset to read-only tools

#### Scenario: Single setup bundle

- **WHEN** the setup bundle is installed without a separate preset bundle
- **THEN** the preset declaration is present and the composed profile selects it through the goal-loop validator

### Requirement: Installer Hindsight phase

The one-command installer SHALL run the local Hindsight provisioning phase after the profile installation and verification, using the documented Hindsight options. It MUST NOT ask for the DeepSeek key or the export location before the profile phase has been installed and verified. The run summary SHALL report the phase as installed, skipped, or failed.

#### Scenario: Fresh machine with prerequisites

- **WHEN** a user runs the documented one-liner on a machine with `uv` and an available DeepSeek key
- **THEN** the profile phase installs and verifies first, the Hindsight phase then provisions the pinned runtime at `http://127.0.0.1:8888`, and the summary reports both phases

#### Scenario: Prompt order

- **WHEN** the Hindsight phase needs the DeepSeek key or the export directory and remote
- **THEN** the installer asks only after the profile installation and verification have reported success

#### Scenario: Dry run

- **WHEN** the installer runs with its dry-run option
- **THEN** it reports the planned Hindsight action and changes no Hindsight file, daemon, logon task, or export configuration

#### Scenario: Explicit opt-out

- **WHEN** the installer runs with `-NoHindsight`
- **THEN** it installs and verifies the profile and reports the Hindsight phase as intentionally skipped

### Requirement: Hindsight readiness skip

The installer SHALL skip the Hindsight phase only when the runtime matches the pinned configuration and answers healthy: the default profile and API version are current, a key resolves without prompting, the pinned tool and the coding-agent and TLS files exist, and `/health` reports a healthy connected database. A skipped phase MUST NOT write Hindsight state, prompt, verify the key, or run a retain/recall round-trip.

#### Scenario: Already configured

- **WHEN** a user reruns the documented one-liner on a machine whose Hindsight runtime is configured, pinned, and healthy
- **THEN** the installer updates the profile as usual, reports Hindsight as already configured, asks no Hindsight question, and makes no Hindsight change

#### Scenario: Optional components absent

- **WHEN** the logon task or the export configuration file is absent but every readiness fact matches
- **THEN** the phase is still skipped because those are user choices or optional components

#### Scenario: Stale or unhealthy runtime

- **WHEN** the profile records another pinned version, the installed tool version differs, or the daemon is not healthy with a connected database
- **THEN** the phase runs and updates or repairs the runtime

#### Scenario: Forced repair

- **WHEN** the installer runs with `-RepairHindsight`
- **THEN** the phase runs even when every readiness fact matches

### Requirement: Hindsight phase failure isolation

The profile installation SHALL remain the run's contract. When `uv`, an available key, or an interactive prompt is missing, the installer SHALL warn, skip the Hindsight phase, leave the profile installed, exit successfully, and name the next action. A failure after the Hindsight phase starts attempting SHALL exit non-zero, state that the profile phase succeeded, and MUST NOT roll back or re-verify the profile.

#### Scenario: Missing uv

- **WHEN** the Hindsight phase needs `uv` and the command is not available
- **THEN** the installer warns, skips the phase, exits successfully with the profile installed, and prints the documented `uv` install command

#### Scenario: Missing key without an interactive prompt

- **WHEN** no key source is available and the session is not interactive
- **THEN** the installer warns, skips the phase, exits successfully, and never writes a placeholder secret

#### Scenario: Provisioning failure after starting

- **WHEN** the phase fails after it starts attempting, for example on a rejected key, an invalid export location, or a foreign listener
- **THEN** the run exits non-zero, reports that the profile phase succeeded, restarts DeepSeek Harness, and leaves the profile in its installed state

### Requirement: Hindsight-only mode and entry point

The installer SHALL provide a Hindsight-only mode that runs the Hindsight phase without reading, writing, or restarting a DSH profile and without requiring the DSH CLI. The root `setup-hindsight.ps1` SHALL be a thin entry point that runs the installer's Hindsight-only mode, using a local sibling installer when present and the published installer otherwise, and MUST NOT duplicate provisioning logic.

#### Scenario: Restore path

- **WHEN** `restore-hindsight.ps1` invokes its sibling `setup-hindsight.ps1` with `-SkipVerify`
- **THEN** the installer's Hindsight-only mode runs, starts the daemon, and touches no DSH profile

#### Scenario: Documented legacy URL

- **WHEN** a user runs `irm .../setup-hindsight.ps1 | iex`
- **THEN** the entry point downloads the published installer and runs its Hindsight-only mode without duplicating the provisioning code

#### Scenario: Machine without a DSH profile

- **WHEN** the Hindsight-only mode runs on a machine with no DSH profile or CLI
- **THEN** it provisions the runtime and reports success without asking for a profile

#### Scenario: Option forwarding

- **WHEN** the entry point receives the documented Hindsight options
- **THEN** it forwards them unchanged to the Hindsight-only mode

### Requirement: Shipped reasoning effort default

The setup owner defaults SHALL set the default agent row's reasoning effort to `max`, so every installation starts with the main session at maximum effort. The profile patch SHALL continue to take precedence over the shipped default.

#### Scenario: Fresh profile default

- **WHEN** the setup is installed into a profile whose own patch does not set the default agent row
- **THEN** the composed profile's default agent row uses `reasoningEffort: max`

#### Scenario: Local override

- **WHEN** the profile patch sets a different reasoning effort on the default agent row
- **THEN** the profile value is effective and the setup layer is unchanged

### Requirement: Pinned third-party bundle installation

The one-command installer SHALL install every bundle declared in `dsh.json` under `installBundles.git`
from its pnpm spec and SHALL select it in `dsh.profile.bundles` before the setup bundle, so the setup
defaults retain precedence. Each declaration MUST be a git spec whose reference is a 40-hex commit,
and the standalone installer MUST carry the same specs; repository validation MUST reject a mismatch
between them and a spec that is not exactly `<source>:<path>#<40-hex commit>`. The selection name MUST
be the package name the profile recorded for that exact spec, which MAY differ from the repository
name and MAY be scoped, so a declaration cannot select a package that does not exist. A failed fetch
MUST warn and leave the rest of the installation complete, and a rerun MUST retry it. The bundle MUST
NOT be vendored into the repository, duplicated as a setup row, or published to the setup's market
index.

#### Scenario: Fresh installation

- **WHEN** the installer runs against a profile that does not have the declared bundle
- **THEN** it installs the package from the pinned spec, selects the package name the profile recorded
  ahead of the setup bundle, and the composed profile contains every row that package's patch declares

#### Scenario: Package name differs from the repository name

- **WHEN** the installed package's name is not the spec's repository name, or is scoped
- **THEN** the installer selects the recorded package name and the verification passes

#### Scenario: Failed fetch

- **WHEN** the pinned spec cannot be fetched
- **THEN** the installer warns, installs the shipped bundles and the setup bundle as usual, and the
  verification does not report the absent bundle as a problem

#### Scenario: Stale pin

- **WHEN** the profile has the bundle installed at a different spec than the declared one
- **THEN** the installer installs the declared spec again instead of skipping the bundle

#### Scenario: Divergent declaration

- **WHEN** `dsh.json` and `install.ps1` disagree about a spec, or a spec is not exactly
  `<source>:<path>#<40-hex commit>`
- **THEN** repository validation fails and names the offending spec

#### Scenario: Default session notifier

- **WHEN** the installer runs against a profile that does not yet have `dsh-notify-me`
- **THEN** it installs the declared commit-pinned bundle, selects `dsh-notify-me` before the setup
  bundle, and the composed profile contains the upstream notification row

### Requirement: Project identity and row namespace

The repository SHALL carry the `dsh-studio` identity in every current namespace: the repository
and Pages URL, the `@dsh-studio/` scope with `@dsh-studio/setup`, the `dsh-studio-` row id prefix
for rows that currently use `dsh-setup-`, and the `dsh-studio:` prompt-section prefix. Installer
defaults SHALL name the same repository.

#### Scenario: Current packages

- **WHEN** the repository package manifests are inspected
- **THEN** every package declares a name under `@dsh-studio/`, and the setup bundle is `@dsh-studio/setup`

#### Scenario: Current rows and sections

- **WHEN** the composition fragments, the generated patches, and the guidance plugins are inspected
- **THEN** every current row id that uses the `dsh-setup-` prefix starts with `dsh-studio-`, the approved Harness-owned `preset-goal-validator` row keeps its id, and the four guidance prompt sections start with `dsh-studio:`

#### Scenario: Installer defaults

- **WHEN** the installer's index and repository defaults are inspected
- **THEN** both name the new repository

#### Scenario: No mixed identity

- **WHEN** a current package name, row id, or prompt section is inspected
- **THEN** it does not keep the old `dsh-setup` spelling

#### Scenario: Historical artifacts keep the old spelling

- **WHEN** archived changes, historical status notes, review records, links to preserved archive directories, and the retired adapter row allowance are inspected
- **THEN** they still use the `dsh-setup` spelling

### Requirement: First release under the new identity

The first release published under the `dsh-studio` identity MUST be `2.0.0`, tagged `v2.0.0`, and
the index at the documented Pages URL MUST list `@dsh-studio/setup` `2.0.0` with its commit pin.
Later releases MUST keep the existing `v<version>` tag rule and are not pinned to `2.0.0`.

#### Scenario: First release under the identity

- **WHEN** the first release under the `dsh-studio` identity is tagged and published
- **THEN** it is version `2.0.0`, the tag is `v2.0.0`, and the index lists `@dsh-studio/setup` `2.0.0` with its commit pin

#### Scenario: Later release under the identity

- **WHEN** a version after `2.0.0` is released under `dsh-studio`
- **THEN** it is tagged `v<version>` under the existing release rule and this requirement imposes no further version

### Requirement: Legacy setup migration

The installer SHALL detect a profile that depends on or selects `@dsh-setup/setup` or a standalone
`@dsh-setup/plugin-*` bundle before writing anything, refuse, and name the offending bundle, its
removal, and the rerun command. The refusal makes no installation or removal and leaves the
selection and patch unchanged; it does not rewrite the patch. A profile with no legacy bundle that
selects `@dsh-studio/setup` reruns as the update requirement describes.

#### Scenario: Legacy profile refused

- **WHEN** the target profile still depends on or selects `@dsh-setup/setup`
- **THEN** the installer stops before changing any file and names the legacy bundle and the removal-and-rerun action

#### Scenario: Standalone legacy plugin refused

- **WHEN** the target profile depends on or selects a standalone `@dsh-setup/plugin-*` bundle and no legacy setup bundle
- **THEN** the installer stops before changing any file, names that bundle and the replacement choice, and installs nothing

#### Scenario: Only one setup after refusal

- **WHEN** the installer refuses a legacy profile that does not yet select `@dsh-studio/setup`
- **THEN** the run installs nothing, and the selection and patch are unchanged, so no second setup is added

#### Scenario: Fresh profile unaffected

- **WHEN** the target profile has no legacy setup and no standalone legacy first-party plugin bundle
- **THEN** the installer proceeds with its normal install and verification

### Requirement: Legacy detection precedence

The migration detection MUST take precedence whenever any legacy dependency or selection remains,
even when the target profile also selects `@dsh-studio/setup`. A mixed profile MUST be treated as
legacy: the run refuses before writing and installs or removes nothing, so its pre-existing
packages, selection, and files remain as they were.

#### Scenario: Mixed profile refused

- **WHEN** the target profile selects both `@dsh-setup/setup` and `@dsh-studio/setup`, or a legacy plugin bundle beside the new setup
- **THEN** the installer stops before writing, performs no installation or removal, and leaves the pre-existing packages, selection, and patch unchanged

#### Scenario: Legacy wins over update

- **WHEN** a mixed profile also satisfies the update requirement's precondition
- **THEN** the migration requirement applies, no update is attempted, and the refusal names the legacy bundle and the removal-and-rerun action

### Requirement: Legacy migration documentation

The installation documentation SHALL name the pre-migration snapshot, the removal steps for the
legacy setup and standalone plugin bundles, and the replacement choice: the full new setup or the
matching `@dsh-studio/plugin-*` bundle, never both. It SHALL state that a market or direct install
bypasses the installer guard, so the legacy bundles are removed first, and that `pnpm dogfood`
refuses a legacy Desktop copy and points to the copy-only rehearsal.

#### Scenario: Market install bypass documented

- **WHEN** the installation documentation is read
- **THEN** it states that a market or direct `dsh plugin add` installation bypasses the installer guard, so the legacy bundles must be removed first

#### Scenario: Dogfood legacy copy documented

- **WHEN** the installation documentation is read
- **THEN** it states that the dogfood command refuses a copied legacy profile and points to the copy-only migration rehearsal

### Requirement: Counterpart-bound retargeting

Prefix substitution SHALL apply only to a package or row that has a current `@dsh-studio`
counterpart. The migration documentation SHALL name each `dsh-setup-…` row id to retarget, how to
verify its effective value, and the three `mounted.section` replacements (`dsh-setup:ponytail`,
`dsh-setup:working-principles`, `dsh-setup:rtk` to `dsh-studio:`) for an
observability override copied from the shipped map.

#### Scenario: Stale row overrides documented

- **WHEN** the installation documentation is read
- **THEN** it names the `dsh-setup-…` profile-patch row ids that stop applying, their `dsh-studio-…` spelling, and how to verify the retargeted override after installation

#### Scenario: Observability sections documented

- **WHEN** the installation documentation is read
- **THEN** it names the three `mounted.section` replacements and states that a copied observability map must use them or report `not mounted`

### Requirement: Retired identity ids

An id with no current counterpart MUST keep its original spelling in migration instructions. The documentation SHALL describe retired delegation, adapter, lazy MCP, and desktop guidance rows as inert without a replacement plugin or first-party row, explain that a profile-owned static `@deepseek-ai/dsh-mcp-client` row supplies an MCP server, and explain that an independently selected standalone bundle provides its row until the user removes it.

#### Scenario: Delegation-rules retirement documented

- **WHEN** the installation documentation is read
- **THEN** it names no replacement plugin for the removed row

#### Scenario: Retired adapter opt-out documented

- **WHEN** the installation documentation is read
- **THEN** it explains that a retired adapter row controls no server, that the setup ships no lazy proxy row, and that a profile-owned static adapter supplies each server

#### Scenario: Retired lazy MCP row documented

- **WHEN** a profile retains an override for `dsh-setup-mcp-lazy` or `dsh-studio-mcp-lazy` and the installed composition contains no such row
- **THEN** the override remains inert, the documentation routes each server to a profile-owned static `@deepseek-ai/dsh-mcp-client` row, and the setup does not rewrite the profile patch

#### Scenario: Retired desktop guidance has no counterpart

- **WHEN** a profile retains an override for the retired desktop automation adapter or guidance row and the installed composition contains no such row
- **THEN** the override remains inert, the documentation offers no replacement first-party row or package, and the setup does not rewrite the profile patch

#### Scenario: Existing standalone installation

- **WHEN** a user reads the migration guidance for a previously selected standalone desktop automation bundle
- **THEN** the guide explains that the selection and dependency are independently owned and remain effective while selected, how to remove both to stop the standalone row, and that a setup update leaves profile-owned server definitions and global runtimes untouched

#### Scenario: Existing standalone lazy MCP installation

- **WHEN** a user reads the migration guidance for the removed Lazy MCP bundle
- **THEN** the guide explains that an independently selected standalone package and its dependency are user-owned, how to remove both, and that a setup update leaves profile-owned server definitions untouched

### Requirement: Resolved setup source

Before changing the target profile, the installer SHALL verify that the index entry names
`@dsh-studio/setup`, that an explicit version or tag fallback is at or above `2.0.0`, that the
package manifest at the resolved commit and subdirectory declares `@dsh-studio/setup` with the
resolved version, and that a local checkout's manifest does the same. Any mismatch MUST be refused
before a target-profile write, including in a dry run, and the same commit or directory is
installed.

#### Scenario: Explicit legacy version refused

- **WHEN** the installer is run with `-SetupVersion 0.62.2`
- **THEN** it stops before changing any file, names the new identity, and installs nothing

#### Scenario: Legacy-tag fallback refused

- **WHEN** the index offers no `@dsh-studio/setup` entry and every release tag predates `2.0.0`
- **THEN** the tag fallback is refused before any profile write and names the new identity

#### Scenario: Correctly named entry with a legacy manifest refused

- **WHEN** an index entry named `@dsh-studio/setup` points at a commit whose `packages/setup` manifest is a legacy package or a different version
- **THEN** the installer refuses before changing the target profile and installs nothing

#### Scenario: Fallback tag with a mismatched manifest refused

- **WHEN** the tag fallback resolves a tag whose `packages/setup` manifest is not `@dsh-studio/setup` at the resolved version
- **THEN** the installer refuses before changing the target profile and installs nothing

#### Scenario: Legacy local checkout refused

- **WHEN** a local setup source declares the legacy package name
- **THEN** the installer stops before changing any file

#### Scenario: New identity resolved

- **WHEN** the index, an explicit version, the tag fallback, or a local checkout resolves `@dsh-studio/setup` at or above `2.0.0` with a matching manifest
- **THEN** the install proceeds with its normal verification

#### Scenario: Verified source installed

- **WHEN** the manifest at the resolved commit and subdirectory matches
- **THEN** the installer installs that same commit and subdirectory, not a re-resolved alternative

#### Scenario: Dry run reports the same refusal

- **WHEN** the installer runs with its dry-run option and a legacy or mismatched source would be resolved
- **THEN** the run reports the refusal and changes no file

### Requirement: Explicit setup spec verification

An explicit `-SetupSpec` SHALL be verified outside the target profile before use: a directory's
manifest is read directly, and a Git spec is resolved and staged at its commit. The manifest MUST
declare `@dsh-studio/setup` at the resolved version; otherwise the run refuses before a
target-profile write. The verified directory or commit is installed.

#### Scenario: Legacy local override refused

- **WHEN** an already-migrated profile is given a legacy local checkout through `-SetupSpec`, in normal or dry-run mode
- **THEN** the installer stops before changing the target profile, names the new identity, and the profile's files are unchanged

#### Scenario: Git override pinned to its commit

- **WHEN** the explicit spec is a Git spec
- **THEN** the resolved commit is staged, its manifest verified, and that same commit installed

### Requirement: Packed source verification

A packed source — a local `.tgz`, an archive URL, or a registry spec resolved to its tarball —
SHALL be staged from its exact bytes and its manifest read from the archive. A legacy or
version-mismatched manifest MUST be refused before a target-profile write. The verified archive
SHALL be retained as an immutable content-addressed file under the profile and installed from that
retained copy; only the temporary staging location is removed.

#### Scenario: Packed archive override installed

- **WHEN** a packed archive's manifest declares `@dsh-studio/setup` at the resolved version
- **THEN** the exact archive is retained, installed from the retained copy, and the run verifies the installed package name and version

#### Scenario: Legacy packed archive refused

- **WHEN** a packed archive's manifest declares the legacy package or a mismatched version
- **THEN** the run refuses before changing the target profile

#### Scenario: Packed install survives staging cleanup

- **WHEN** the packed source is installed and the temporary staging location is removed
- **THEN** the profile records the retained content-addressed archive, and a reinstall from the saved manifest and lockfile in a clean fixture profile with a fresh empty package store resolves it

### Requirement: Immutable archive retention

Each verified packed archive SHALL be retained as one immutable file keyed by its content digest.
Two archives that declare the same package name and version but differ in bytes MUST each keep
their own retained file, so every saved lockfile can reinstall from the archive it recorded.

#### Scenario: Two builds of one version

- **WHEN** two packed archives declare `@dsh-studio/setup` at the same version with different bytes
- **THEN** both retained files remain, and each saved manifest and lockfile reinstalls from its own archive in a clean fixture profile with a fresh empty package store

### Requirement: Shipped Agent teamwork default

The setup owner defaults SHALL set `defaultEnabled: true` and `maxTasks: 256` on the shipped `agent-team` row on every installation. New root sessions, including ordinary forks, SHALL start in Team mode before their first model step unless a profile override or saved selection specifies otherwise. Saved selections MUST take precedence. Resuming a session MUST NOT apply the default, even without a saved selection. Descendants SHALL follow their live root's current mode.

#### Scenario: Fresh installation creates a Team-enabled root

- **WHEN** a freshly installed profile without an `agent-team` override creates a root session with no saved Team mode selection
- **THEN** Team mode is on before the first model step and the task limit is 256

#### Scenario: Ordinary fork uses the creation default

- **WHEN** an ordinary fork creates a new root session with no saved selection in a profile using the setup default
- **THEN** the fork starts in Team mode before its first model step

#### Scenario: Profile override restores off-by-default creation

- **WHEN** the profile patch sets `defaultEnabled: false` and `maxTasks: 256` on `agent-team` and a new root has no saved selection
- **THEN** the root starts with Team mode off and the task limit is 256

#### Scenario: Saved selection wins

- **WHEN** a root session already has a saved selection of Team mode off and the profile defaults new roots to Team mode on
- **THEN** the session keeps Team mode off

#### Scenario: Resume without a saved selection

- **WHEN** a session with no saved Team mode selection resumes after the setup default takes effect
- **THEN** the session resumes without applying or saving the creation default

#### Scenario: Descendants follow a live mode change

- **WHEN** a live root switches Team mode off or on while it has a descendant
- **THEN** the descendant uses the root's updated mode on its next model step

### Requirement: Profile-owned Windows desktop control

Windows desktop control SHALL remain a profile-owned DSH capability. The setup MUST NOT ship a desktop automation MCP server, its guidance package or skill, an associated prerequisite or runtime inventory row, or an Observability signal for that integration. The setup and installer MUST NOT add, select, duplicate, or configure the experimental DSH Computer use bundle.

#### Scenario: Fresh installation without Computer use

- **WHEN** the setup or one-command installer runs against a profile without `@deepseek-ai/dsh-cua-bundle`
- **THEN** the installation adds no desktop automation package, guidance, server, dependency check, or `ui-cua` row and makes no Computer use bundle selection

#### Scenario: Existing Computer use selection

- **WHEN** the target profile already selects `@deepseek-ai/dsh-cua-bundle` with its `ui-cua` row
- **THEN** the setup update preserves that selection and its effective configuration without mounting a duplicate row

#### Scenario: Existing machine-local automation configuration

- **WHEN** a machine has a separately installed automation runtime or the profile patch defines its own MCP server
- **THEN** the setup update performs no global package installation or removal for that runtime and leaves the profile patch byte-identical

### Requirement: Owner defaults and profile-owned MCP

The setup patch SHALL carry the default model and reasoning effort, theme, UI preferences, agent preset selection, Agent teamwork for new root sessions, and the Observability map attributing tools and injected message source kinds to shipped plugins. The profile patch MUST retain precedence. The setup MUST NOT read or rewrite it.

#### Scenario: Fresh profile defaults

- **WHEN** the setup is installed into a profile whose own patch is empty
- **THEN** the setup's model, theme, UI, preset, and Agent teamwork defaults are effective without further configuration

#### Scenario: No shipped MCP server

- **WHEN** the setup is installed with no MCP override in the profile patch
- **THEN** the composed profile mounts no lazy MCP row or proxy tools and no static adapter row

#### Scenario: Local override

- **WHEN** the profile patch already sets a value that the setup also sets
- **THEN** the profile value is effective and the profile patch file is not modified by installation

#### Scenario: Profile-owned static adapter

- **WHEN** the profile patch adds a static `@deepseek-ai/dsh-mcp-client` row for its own server
- **THEN** the static adapter is effective and the setup ships no such static row

#### Scenario: Observability attribution default

- **WHEN** the setup is installed with no observability override in the profile patch
- **THEN** the composed observability row carries the shipped signal map, and the Observability view attributes a mapped tool to its plugin row
- **AND** the map carries no signal for disabled or removed MCP integrations

### Requirement: Explicit prerelease local checkout

Running the local installer from an alpha or RC checkout without explicit selection SHALL refuse before changing any profile and MUST name the explicit version or commit-pinned specification option. An explicit local prerelease selection SHALL install that exact version; a stable local checkout keeps its default local development path.

#### Scenario: Prerelease local checkout without parameters

- **WHEN** the installer runs from a local checkout whose setup version is alpha or RC and neither an explicit version nor a specification is supplied
- **THEN** the installer refuses before changing the profile and names the explicit selection options

#### Scenario: Explicit local prerelease selection

- **WHEN** the user supplies the matching explicit version or commit-pinned specification for a local alpha or RC checkout
- **THEN** the installer installs that exact prerelease and verifies the installed version

#### Scenario: Stable local checkout

- **WHEN** the installer runs from a local checkout whose setup version is stable and no explicit selection is supplied
- **THEN** the installer uses that local checkout as before

### Requirement: Default-enabled local session tools bundle

The setup bundle SHALL ship and enable the session-tools plugin row by default, with its package vendored through setup dependencies and generated patch, while leaving the Remote agents row disabled by default. A fresh installation MUST provide local root-session tools without enabling Remote agents; disabling the session-tools row MUST remove those tools without enabling or changing Remote agents, and generation MUST fail when the bundle is missing, duplicated, or drifted.

#### Scenario: Fresh installation

- **WHEN** a profile installs the setup bundle with default selection
- **THEN** the session-tools row is active, the Remote agents row is disabled, and local root-session tools are available

#### Scenario: Session tools are disabled

- **WHEN** the owner disables the session-tools row
- **THEN** its local tools are absent and the Remote agents row and configuration remain unchanged

#### Scenario: Generated setup drifts

- **WHEN** the session-tools fragment, package dependency, or vendored files are missing, duplicated, or differ from generated output
- **THEN** `pnpm gen:check` or `pnpm validate:repo` fails before installation

### Requirement: Shipped Codex reasoning effort default

The one-command installer SHALL ensure top-level `model_reasoning_effort = "max"` and
`plan_mode_reasoning_effort = "max"` in `$CODEX_HOME/config.toml` (default
`$HOME/.codex/config.toml`). Top-level detection MUST honor TOML syntax, including bare and quoted
keys, comments, basic/literal strings and their multi-line forms, and multi-line arrays or inline
tables. Existing top-level values, comments, tables, unrelated keys, and every original byte
(including mixed line endings and a missing trailing newline) MUST be preserved; only missing
top-level keys are inserted. Existing files are backed up before a change, dry runs write nothing,
and a configured file stays unchanged on rerun.

#### Scenario: Missing Codex effort defaults

- **WHEN** the installer runs on a machine whose Codex config has neither top-level key
- **THEN** both keys are written with value `"max"`
- **AND** a new file is created without a backup when no Codex config existed

#### Scenario: Existing local Codex override

- **WHEN** the file already sets a top-level `model_reasoning_effort` and a different value via
  `CODEX_HOME` or the native Codex config directory
- **THEN** that value and the rest of the file are preserved

#### Scenario: Partial keys and table scope

- **WHEN** one top-level key exists and the other appears only inside a TOML table
- **THEN** only the missing top-level key is added with value `"max"`
- **AND** the table entry is unchanged

#### Scenario: Quoted keys and multi-line values

- **WHEN** a target key appears quoted at the top level or a key-like line appears inside a
  multi-line string, comment, array, or inline table
- **THEN** it is recognized according to TOML syntax and no duplicate top-level key is created
- **AND** the original value text is preserved byte-for-byte

#### Scenario: Mixed line endings and no trailing newline

- **WHEN** the existing file mixes LF and CRLF lines or lacks a final newline
- **THEN** every original byte stays intact and only the new key lines are inserted with the
  detected newline style

#### Scenario: Dry run and rerun

- **WHEN** the installer runs with `-DryRun`
- **THEN** it reports the planned Codex keys and writes no file
- **WHEN** the installer runs again with both keys present
- **THEN** the file stays byte-for-byte unchanged and no new backup is created

#### Scenario: Concurrent local edit

- **WHEN** the Codex config changes after the installer starts but before it writes the default
- **THEN** the installer re-reads the latest content and re-merges from it, preserving the
  concurrent explicit value, or aborts without overwriting if the file keeps changing
