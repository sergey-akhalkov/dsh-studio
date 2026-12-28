# AGENTS.md

Operating guide for coding agents in **dsh-studio**: a portable, installable DeepSeek Harness (DSH)
setup. The source of truth for one setup bundle, the individual plugin bundles it contains, a
static plugin-market index, and the one-command installer.

This file is the fast path, not the manual: it is capped at 16,000 bytes and injected on every
request. Repository detail lives in [docs/contributing.md](docs/contributing.md) (repository map,
commands, plugin checklist, CI gate, hard rules, troubleshooting); change history and owner
follow-ups live in [docs/openspec-status.md](docs/openspec-status.md). User-facing behavior:
[docs/plugins.md](docs/plugins.md), [docs/install.md](docs/install.md) (installation, updates,
dogfood), [docs/releasing.md](docs/releasing.md); bundle composition:
[docs/setup-composition.md](docs/setup-composition.md).
Accepted requirements live in `openspec/specs/`; the parent change is archived at
[openspec/changes/archive/2026-10-26-add-portable-dsh-setup](openspec/changes/archive/2026-10-26-add-portable-dsh-setup).
Read this file, then only the page needed.

## 1. One-paragraph mental model

A DSH **profile** is `package.json` (with an ordered `dsh.profile.bundles` list) plus
`cordis.patch.yml`. Only **directly selected** bundles contribute a patch layer; transitive bundle
dependencies are never applied. A **bundle** is a package that declares `dsh.bundle.patch`;
installing it means adding the package dependency **and** appending its name to
`dsh.profile.bundles` (what `dsh plugin --profile <name> add <spec>` does). This repo ships
`@dsh-studio/setup`: a generated meta-bundle whose patch inserts every plugin row and then applies
owner defaults, and which vendors every plugin's publishable files under
`packages/setup/node_modules` so one git install ships all code. `install.ps1` performs
the shipped-bundle selections a third-party bundle cannot do and installs the setup last.

Supported DSH: open `enginesDsh` floor in `dsh.json`; default CLI and CI take the newest published
stable or rc. Toolchain ranges live in `package.json`.
Repo package version: one version for all packages; `pnpm release:prepare` sets it and
`package.json` is authoritative.

## Code is the source of truth

Write code and tests as short and clear as possible; prefer deletion over addition. Comments explain
only why the code cannot show, never restate it. Do not add prose docs or comments that restate
behavior: source, tests, schemas and command help are the reference. Keep this file within its byte
budget by deleting stale detail and pointing to code, not by moving it into docs.

## 2. First commands

```sh
pnpm install

pnpm check                   # full suite: typecheck -> lint -> build -> test
pnpm verify:changed          # batch/release gate: static checks + changed modules' vitest
pnpm exec vitest run <file>  # narrow check on an intermediate commit
pnpm test:runtime <file>     # per-file suite runtime against the budget
pnpm gen:check               # generated files match their sources
pnpm validate:repo
pnpm dogfood                 # Windows: verify install.ps1 against a copy of the live desktop profile
```

Intermediate commits run narrow checks; `pnpm verify:changed` covers a batch/release at the configured pool, never lowered for timing failures. **Implement and verify first; build/test once after implementation**, never between rounds; in the final phase rerun only failures, and rerun only affected checks if inputs change.

**Overlap heavy commands with independent work.** Run heavy commands in the background; do ready independent work instead of idle-waiting; never run build/gen against moving inputs.

## 3. Repository map: handwritten vs generated

- **Handwritten**: plugin sources and metadata, `scripts/**`, `docs/**`, `README.md`, `dsh.json`,
  `openspec/**`, and `install.ps1` (carefully).
- **Generated, never hand-edited**: plugin `cordis.patch.yml` (`pnpm gen`), `lib/**` (`pnpm build`),
  `packages/setup/{package.json,cordis.patch.yml,node_modules/@dsh-studio/**}` (`pnpm gen`),
  `market/**` (CI release), vendored Ponytail assets (`pnpm ponytail:update`).
- Generated output is committed: after a source change, run `pnpm gen` and/or `pnpm build`, then
  commit; CI rejects drift.

Path-by-path table:
[docs/contributing.md](docs/contributing.md#repository-map-handwritten-vs-generated).

## 4. Create a new plugin package

Name it `packages/plugin-<name>`, package name `@dsh-studio/plugin-<name>`; start from the closest
existing package shape (`packages/plugin-rust` is Host-only). The full checklist is
[docs/contributing.md](docs/contributing.md#create-a-new-plugin-package-the-main-task).

## 5. OpenSpec workflow (requirements are spec-driven)

`openspec/config.yaml` requires **English**. Accepted requirements are the main
specs in `openspec/specs/`; a change lives in `openspec/changes/<name>/` as `proposal.md`, `design.md`,
delta specs, and `tasks.md`, and is archived under `openspec/changes/archive/<date>-<name>/`.

Flow: **propose** (proposal -> design -> delta specs -> tasks) -> **apply** (implement and tick
tasks) -> **sync** deltas into main specs -> **archive**. `@dsh-studio/plugin-openspec` manages the
official standalone OpenSpec CLI privately in a user cache, materializes the six official workflow
skills from the selected CLI into its private cache, appends plugin-owned delivery guidance to
`openspec-propose`/`openspec-update-change`/`openspec-apply-change`, and appends the Explore
collaboration guidance to `openspec-explore` in the delivered body without editing cached upstream
skill files or workspace files. The delivered skills keep normal user/project
precedence. A behavior change that touches a documented requirement updates its delta spec and design
rationale in the same change.

## 6. Change owner defaults

Edit `packages/setup/defaults.yml`, then `pnpm gen`, commit the regenerated
`packages/setup/cordis.patch.yml`, and run `pnpm validate:repo`. A patch replaces the whole `config`
object, so restate every option; machine-local values belong in the profile patch, never in this
repo. Detail: [docs/contributing.md](docs/contributing.md#change-owner-defaults).

**Scope default.** A change or idea the owner raises is setup-wide: implement it in the repository so
every machine that installs the setup receives it. Machine-local scope only when the owner explicitly asks.

## 7. Change DSH support

`pnpm dsh:update` and default dev/build/test hooks resolve the newest published stable or rc release,
rewrite every DSH/Cordis/Node pin and open floor, then install, build, and run `gen`. CI tests newest
stable or rc. See [docs/contributing.md](docs/contributing.md#change-dsh-support).

## 8. Release

**A push without a new version is not a release request.** The pushed tip must bump the shared version from its parent; never add fixes under an already-bumped version. After a green affected-module gate: `pnpm release:prepare --version X.Y.Z` (bumps, `gen`, gate; rc runs `verify:changed:static` without Vitest), stage, `git diff --exit-code`, commit, push; CI tags `v<version>` and publishes. Run `validate:composition`/`validate:installer` only when setup inputs change.
**After every release:** after green CI/release/index, run `pnpm dogfood`, back up profile files, apply released setup in-process via `plugin_manager` (`install_bundle`, released commit spec), and verify version/bundle; never restart/reload or run `install.ps1` from a hosted shell ([procedure](docs/releasing.md#procedure)).

## 9. Tests

Vitest covers `packages/*/test/**` and `scripts/test/**`: `pnpm test`, or
`pnpm exec vitest run <file> -t "<name>"` for one test. Tests that load built `lib/**`
output need `pnpm build` first. `pnpm verify:changed` runs only changed module suites; `pnpm test` runs
all. Detail:
[docs/contributing.md](docs/contributing.md#tests).

## 10. CI gate

`.github/workflows/release.yml` is the only CI workflow: a push to `main`, a PR, or dispatch runs
build, drift, typecheck, lint, affected-module Vitest (skipped for rc), repo validation, and setup/composition
validators when needed on `windows-latest`; a lane branch without a PR gets no run, so local checks
are authoritative — narrow per commit/handoff, `pnpm verify:changed` per batch/release.
Any failing step blocks merge or release; a main push with an untagged version also publishes. See
[CI gate](docs/contributing.md#ci-gate-what-blocks-a-merge).

## 11. Hard rules and gotchas

- **Never clear the Harness home**: never delete, move, or reset `~/.dsh`, `~/.pg0`, `~/.hindsight`,
  or `desktop`; no recursive delete/`git clean -fdx`/`/MIR` outside the workspace; rename instead.
  Clean tests use throwaway `DSH_HOME`; live writes need approval + backup
  ([docs/session-safety.md](docs/session-safety.md)).
- **Capture what you are not fixing now**: file a bug/improvement issue before continuing
  (`gh issue create`, no secrets/session dumps); template:
  [docs/contributing.md](docs/contributing.md#capture-out-of-scope-bugs-and-ideas).
- **Never hand-edit generated files** (`packages/*/cordis.patch.yml`, `packages/*/lib/**`,
  `packages/setup/{package.json,cordis.patch.yml,node_modules/**}`): run `pnpm gen`/`pnpm build` and
  commit.
- **Vendored Ponytail assets are generated** (`packages/plugin-ponytail/assets/**`,
  `ponytail.lock.json`): refresh with `pnpm ponytail:update`. OpenSpec has no vendored upstream skill
  assets or repository updater; its plugin downloads and verifies the official standalone CLI at
  runtime and materializes the matching official skills into its private cache.
- **`packages/setup` is outside the pnpm workspace on purpose**: never add it or run installs inside
  (pnpm would prune the tracked vendored `node_modules`).
- **No install-time scripts** in any published manifest; prebuilt `lib/` ships.
- **`engines.dsh` must be byte-identical to `dsh.json` -> `enginesDsh`**, and `install.ps1`'s
  `$DshEngineRange` plus both bundle lists stay in sync with `dsh.json`; `validate:repo` enforces it.
- **Row ids are global**, match `^dsh-studio-...$`, and are unique. Fragments mount only their own
  package except the approved `@deepseek-ai/dsh-mcp-client` adapter.
- **A configuration patch replaces the entire `config` object** (including `defaults.yml`); a
  setup-row disable is folded into the row's insert entry.
- **The setup bundle stays pure**: no shipped-bundle selections or duplicate rows;
  `install.ps1` selects setup last and never edits `cordis.patch.yml`.
- **Never put absolute machine paths, credentials, sessions, or private keys in tracked files**
  (including docs); `validate:repo` rejects them and scans vendored `packages/setup/node_modules`.
- **Owner-open files stay out of `.tmp/`** (except answer pages under `.tmp/answers/`); other
  deliverables go in `.dsh/design/`, full path named.
- **LF everywhere.** `.gitattributes` forces `eol=lf` because `gen:check` compares bytes.
- **Markdown is Biome-checked**: run `pnpm exec biome check --write <touched-files>` after editing docs.
- **NodeNext + strict TypeScript**: scripts import `.ts`; emitted packages omit `allowImportingTsExtensions`.
- **`install.ps1` runs through `Invoke-Expression`**: no bare `exit` (`irm | iex` would terminate
  the user's shell); `validate:repo` rejects it.
- **`pnpm verify:changed`/`pnpm validate` miss stale committed build output**: also run
  `pnpm build && git diff --exit-code` and `pnpm gen:check` before committing.
- **`market/` is generated and gitignored**; never commit it; the artifact is exactly `index.json` +
  `icons/` with `.svg` files only.
- **Desktop profile is Electron-owned**: never restart/reload it or run `install.ps1` from a hosted
  shell (kills the session); use `pnpm dogfood` and the §8 in-process `plugin_manager` rollout.
- **Develop in the Web dev host** (`pnpm dev`): edits apply live in a Desktop-mirroring profile;
  never restart/reload that host from a session.
- **UI follows the house palette**: copy the nearest shipped control's tokens, sizes, and fonts; invent none.
- **Do not combine** the setup bundle with an individual plugin bundle for the same plugin.
- **Fresh `main` first.** Before any code work — research, worktree creation, edits, or commands —
  fetch the latest `main` from `origin` and work from that fresh tip; create worktrees from it,
  never from stale `main`.
- **Concurrent sessions are normal.** Never stash, revert, or commit another session's changes;
  work on your own branch/worktree.
- **Never bypass release validation.** No skip markers or manual publication: only rc releases skip
  affected-module Vitest automatically; all other required checks run.

## 12. Where to look

| Need                                    | File                                                                              |
| --------------------------------------- | --------------------------------------------------------------------------------- |
| Add/change a plugin, Client slots, HMR  | [docs/plugins.md](docs/plugins.md), `packages/plugin-rust/**` (package shape)     |
| Setup patch/manifest/vendor generation  | [docs/setup-composition.md](docs/setup-composition.md), `scripts/lib/generate.ts` |
| Installer, manual install, dogfood      | [docs/install.md](docs/install.md), `install.ps1`, `scripts/dogfood.ts`           |
| Release, Pages, version accumulation    | [docs/releasing.md](docs/releasing.md), `.github/workflows/release.yml`           |
| Requirements, history, owner follow-ups | `openspec/specs/*/spec.md`, [docs/openspec-status.md](docs/openspec-status.md)    |
| DSH API types                           | `node_modules/@deepseek-ai/cordis`, `node_modules/@deepseek-ai/dsh-client-ui-*`   |

Troubleshooting and reference table:
[docs/contributing.md](docs/contributing.md#troubleshooting).

## Language

- Answer in Russian only.
