## MODIFIED Requirements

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

When a Desktop profile exists, its current patch MUST remain the base of the development patch on
every start. The browser-owned `locale.preference` and
`ui-settings-general.welcomeNoticeVersion` values MAY be carried from the previous development
patch only when the Desktop patch has no value for that exact field; an explicit Desktop value MUST
win, other fields of a matching Desktop entry MUST be preserved, and no other development-only
entry or option may be carried.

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
  the owned `hmr` entry and filling the two browser-owned fields only when Desktop lacks them

#### Scenario: Browser-owned settings survive a restart

- **WHEN** the previous development patch holds a language preference or preview-notice
  acknowledgement and the current Desktop patch has no value for that field
- **THEN** the rewritten development patch carries that exact field, so the Web host opens with the
  chosen language and does not show the acknowledged notice again

#### Scenario: Explicit Desktop settings win

- **WHEN** the Desktop patch sets the language preference or preview-notice version and the previous
  development patch holds a different value
- **THEN** the rewritten development patch keeps the Desktop value and preserves other fields of
  that Desktop entry

#### Scenario: Unrelated development entries are replaced

- **WHEN** the previous development patch has entries other than the two browser-owned settings and
  the Desktop patch does not
- **THEN** those entries do not appear in the rewritten development patch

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
