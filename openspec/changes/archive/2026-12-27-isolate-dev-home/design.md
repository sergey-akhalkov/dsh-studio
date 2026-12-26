# Design

## Context

The installed DSH keeps all user data under one Harness home. `@deepseek-ai/dsh-home-paths` resolves
that root once from `DSH_HOME` or `~/.dsh`; sessions, profile directories, storages, credentials, the
user-global `AGENTS.md`, and the home-level patch are all children of it. The DSH documentation
therefore recommends separate `DSH_HOME` directories for Host instances that must be isolated.

`pnpm dev` previously ran its `dev` profile in the live home. Its seed copied Desktop's bundle
selection, non-managed dependencies and owner patch only when the development patch held no entries,
and its host inherited the live home. That made Web testing share mutable session and storage state
with Desktop and made the Web settings a stale first-run snapshot.

## Goals / Non-Goals

**Goals:**

- Web development never shares session, storage, cache, log, attachment, workspace-index, or plugin
  state with the Desktop host.
- Every launch gives the Web host the current Desktop bundle selection, non-managed dependencies,
  full owner patch, credentials, environment settings, and user instructions, plus the workspace
  plugins linked from this checkout.
- The live home, including `profiles/desktop`, is read-only to the runner.
- The existing live Client/Host apply loop, review deferral, CLI resolution, and shutdown ownership
  continue to work unchanged.

**Non-Goals:**

- Copying or resuming Desktop sessions in the Web app; Web sessions live only in the development
  home.
- Isolating external services that are intentionally machine-wide (a Telegram bot token or other
  single-consumer integration, Hindsight's shared daemon, a shared `~/.agents` root without a
  `DSH_AGENTS_HOME` override).
- Multiple simultaneous development hosts sharing one development home.
- Changing the Desktop application or installing anything into its profile.

## Decisions

### D1. Use a separate Harness home, not a second profile in the live home

The development host runs with `DSH_HOME` set to its own directory. This is the only boundary that
separates the single-root stores: the profile is one child of the home, while sessions, storages,
attachments, credentials, and many plugin state files are siblings outside it. Redirecting only a
session path would leave unknown plugin state and workspace data shared.

### D2. Development-home location and guardrails

With no override, the development home is the live home's resolved absolute path plus `-dev`:
`~/.dsh` becomes `~/.dsh-dev`, and a custom `DSH_HOME=/x/home` becomes `/x/home-dev`. A non-empty
`DSH_DEV_HOME` names it explicitly. The runner resolves and normalizes both paths before use.

It refuses a development home equal to the live home, inside the live home, or containing the live
home. The development home must be outside the live home entirely, so a development `profiles`
directory can never sit beside the Desktop profile and a copied settings directory can never contain
the live store. The default is the discoverable sibling. The old `~/.dsh/profiles/dev` from earlier
versions is not reused; its sessions were part of the shared live store and are not imported.

### D3. Copy settings on every start, never session data

The runner reads the live home and copies only these settings into the development home:

- Root: `.credentials.yaml`, `.env`, `AGENTS.md`, `cordis.patch.yml` (when present) and the
  user-level `skills/` directory (when present). Missing optional files do not fail the launch.
- Desktop profile: every top-level regular file except `package.json`, `cordis.patch.yml` and
  `pnpm-lock.yaml`. This carries `cordis.yml`, `pnpm-workspace.yaml`, `.npmrc`, and plugin-managed
  profile settings such as `.dsh-setup-question-timeout.json`.
- Desktop manifest: bundle selection and non-managed dependencies are mirrored into the development
  profile. The development target (`packages/setup` or one workspace plugin) is linked from the
  checkout and added last.
- Desktop patch: when the Desktop profile exists, its `cordis.patch.yml` (or an empty patch when the
  file is absent) is the base on every launch; the runner only adds or removes its owned `hmr` entry.
  Without a Desktop profile, the existing development patch or the shipped template is the fallback.

Never copied: `sessions/`, `storages/`, `attachments/`, `cache/`, `logs/`, `llm-deepseek/`,
`.dsh-studio-backups/`, `.anonymous-user-id`, `.dsh-setup-telegram.json`, `hindsight-export.json`,
profile `node_modules/`, `.plugin-manager/`, and `pnpm-lock.yaml`. The development home generates and
keeps its own copies of those runtime stores, so its own sessions survive `pnpm dev` restarts while
Desktop sessions never appear in the Web page. `skills/` is copied additively; deleting a skill in
Desktop does not delete an older development copy in this change.

### D4. Mirror the whole active Desktop profile each launch

The previous design preserved development-only bundle additions and page-written patch entries.
That conflicts with the requirement for a full, current Desktop copy: a toggle or language changed
in Web would drift from Desktop, and a Desktop change after first use would never arrive.

`mirrorPlan` now returns exactly Desktop's bundles minus the managed first-party packages, followed
by the requested target. It no longer carries local development bundles forward. When the Desktop
profile exists, dependencies that are neither the target nor a mirrored non-managed Desktop
dependency are removed through `dsh plugin --profile dev remove`; the Desktop installs keep the
existing CLI-managed path. Without a Desktop profile the fallback keeps the previous managed
reconciliation so a standalone development profile still works.

The old page-written settings guarantee is intentionally removed: settings the development page
writes are overwritten on the next launch by the current Desktop copy. Web tests that need temporary
settings should make them after launch or use `--plugin` mode.

### D5. Build the host environment from the development home

Every profile command (`init`, `plugin add/remove`, and the host) receives an environment copy with
`DSH_HOME` set to the development home, and with `DSH_PROFILE` and `DSH_PROFILE_DIR` removed so a
parent Desktop shell cannot leak its profile identity. Other inherited variables, including a
deliberate `DSH_AGENTS_HOME`, stay as the operator set them. The CLI shim a wrapped `DSH_CLI` or
download fallback needs is written under the development home, never the live home.

The existing Windows Hindsight-only provisioning phase keeps targeting the live home: Hindsight is a
machine-level daemon and its readiness/export configuration lives there. It is skipped when already
healthy and never copies the Hindsight database config into the development home. This is the one
documented live-home interaction outside the read-only settings copy.

### D6. Keep the live-apply loop unchanged

The build watcher, artifact polling, Client swap, guarded profile recomposition trigger, review
deferral, and process-tree ownership remain unchanged. They now read and write the development
profile inside the development home. `--refresh` keeps recreating that profile from the shipped
`web` template; it does not delete the development home's sessions or other stores.

## Risks / Trade-offs

- **Repeated copy cost** — settings files are small; copying them each launch is cheaper than a
  profile reinstall. Node modules and lockfiles are intentionally left to the CLI and development
  profile.
- **Copied external credentials** — the development home holds a copy of API keys and grants.
  Credentials changed in Web do not propagate back; Desktop remains the source of truth and the next
  launch overwrites them. This is required for the Web app to authenticate against the same models.
- **External singletons still conflict** — if Desktop enables a plugin that intentionally uses one
  external consumer (for example the Telegram bridge), a copy in Web can poll the same account too.
  File isolation cannot solve that; keep such integrations disabled in the development profile or
  use `--plugin` mode with a separate test account. The docs state this boundary.
- **Settings are not written back** — Web-only page settings are overwritten on the next launch;
  `--refresh` still only resets the development profile template.
- **Hindsight phase touches the live home** — its machine-level provisioning is documented and only
  runs on Windows; the development profile and session stores remain isolated.

## Migration Plan

`pnpm dev` starts using the development home on its next run. The live profile and old
`~/.dsh/profiles/dev` are left untouched; the old development profile is unused by the new loop.
Operators can rename the old profile or the new `~/.dsh-dev` at any time to reset local state.
There is no tracked-file migration and no release step beyond the normal repository gate.
