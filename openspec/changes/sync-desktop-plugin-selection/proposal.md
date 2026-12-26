# Proposal

## Why

The Desktop app stores plugin enablement only in its machine-local profile (`package.json` and
`cordis.patch.yml`). Those choices are lost on a new machine or profile and cannot be reviewed or
recovered with the repository. The owner wants the enabled/disabled plugin state from Desktop kept
in Git `main`, without committing credentials or unrelated machine-local configuration.

## What Changes

- Add a Host-only setup plugin `@dsh-studio/plugin-selection-sync` (row
  `dsh-studio-selection-sync`), inert unless the desktop profile configures the absolute path of a
  local `dsh-studio` checkout.
- Read only the saved profile files and the installed setup patch to produce a deterministic
  `profiles/<profile>.plugins.json`: ordered selected bundles and a boolean for every setup-inserted
  row after literal profile toggles. Never read runtime status, option values, or credentials.
- On plugin start and every `plugin-manager/changed` event, publish that document to the configured
  remote branch (defaults `origin` and `main`) through Git plumbing: fetch the tip, create a commit
  containing only the snapshot, and push it. Identical content is a no-op; a rejected push retries
  from a fresh fetch. The checkout's working tree, index, and local branch are untouched.
- Keep the plugin inert in `dev` and other profiles unless configured, and validate the tracked
  path. Log failures without blocking management.
- Add tests, generated composition output, and documentation.

## Capabilities

### New Capabilities

- `plugin-selection-sync`: opt-in, deterministic publication of the Desktop profile's saved bundle
  and setup-plugin enablement to a Git branch.

### Modified Capabilities

None.

## Impact

- New package `packages/plugin-selection-sync`, added to `tsconfig.json`, lockfile, generated setup
  package, and vendored setup copy.
- `docs/plugins.md`, `README.md`.
- A machine-local profile must add `repository: <absolute checkout path>` to enable publishing; no
  machine path is added to tracked files or shipped defaults.
