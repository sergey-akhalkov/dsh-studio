# Proposal

## Why

`pnpm dev` currently starts the development Web host against the live Harness home. The Web host and
the Desktop app therefore share sessions, projection caches, workspace state, credentials, settings,
and plugin state. The development loop also seeds `profiles/dev` from Desktop only on its first start,
so later Desktop settings no longer reach the Web app.

For plugin work the owner wants a conflict-free Web host with the current Desktop settings and the
unreleased workspace plugins, but without importing the Desktop sessions.

## What Changes

- Run the development host in a dedicated development Harness home, defaulting to the live home path
  with a `-dev` suffix (`~/.dsh-dev` for the default home) and overridable with `DSH_DEV_HOME`.
- Seed and refresh the development home on every start from the live home's settings: the Desktop
  profile selection, its non-managed dependencies, its complete owner patch, the profile's other
  configuration files, root credentials, `.env`, user-global `AGENTS.md`, the home patch, and
  user-level skills. The live home is read only for this copy.
- Do not copy sessions, projection caches, workspace state, attachments, caches, logs, or other
  session-derived state. The development host keeps its own such state in the development home, so
  Web-created sessions persist across development restarts while Desktop sessions never appear.
- Replace the earlier "preserve page-written development settings" behavior: every launch mirrors the
  current Desktop bundle selection and patch and drops stale development-only dependencies when the
  Desktop profile exists. The requested workspace plugin remains linked from the checkout, and the
  setup mode still refreshes the vendored tree with `pnpm gen`.
- Put the generated CLI shim in the development home and spawn the host with `DSH_HOME` pointing at
  it, without inherited `DSH_PROFILE`/`DSH_PROFILE_DIR` markers from the caller.
- Document the sandbox, its copy boundary, the reset path, and the remaining machine-level exceptions
  (shared `~/.agents` when `DSH_AGENTS_HOME` is not overridden, and the existing Windows Hindsight
  provisioning phase).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `dev-loop`: the development command now owns an isolated development Harness home and refreshes a
  copy of Desktop settings on every start while never copying Desktop session data.

## Impact

- `scripts/dev.ts`, `scripts/lib/dev-loop.ts`, and `scripts/test/dev-loop.test.ts`.
- `docs/plugins.md`, `docs/contributing.md`, `openspec/specs/dev-loop/spec.md` (synced after the
  change is accepted).
- The local machine gains a `dev` profile inside the dedicated development home; the live harness
  home and its `desktop` profile are not modified by the runner.
- No plugin, setup composition, installer, release, or dependency change.
