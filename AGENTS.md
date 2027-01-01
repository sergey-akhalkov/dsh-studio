# AGENTS.md

Operating guide for coding agents in **dsh-studio**: a portable, installable DeepSeek Harness (DSH)
setup. The source of truth for one setup bundle, the individual plugin bundles it contains, a
static plugin-market index, and the one-command installer.

This file is the fast path, not the manual: it is capped at 16,000 bytes and injected on every
request. Accepted requirements live in `openspec/specs/`; the parent change is archived at
[openspec/changes/archive/2026-10-26-add-portable-dsh-setup](openspec/changes/archive/2026-10-26-add-portable-dsh-setup).
Read this file, then inspect the code, tests and specs it points to.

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

- **Handwritten**: plugin sources and metadata, `scripts/**`, `README.md`, `release-notes/**`,
  `assets/**`, `presets/**`, `dsh.json`, `openspec/**`, and `install.ps1` (carefully).
- **Generated, never hand-edited**: plugin `cordis.patch.yml` (`pnpm gen`), `lib/**` (`pnpm build`),
  `packages/setup/{package.json,cordis.patch.yml,node_modules/@dsh-studio/**}` (`pnpm gen`),
  `market/**` (CI release), vendored Ponytail assets (`pnpm ponytail:update`).
- Generated output is committed: after a source change, run `pnpm gen` and/or `pnpm build`, then
  commit; CI rejects drift.

## 4. Create a new plugin package

Name it `packages/plugin-<name>`, package name `@dsh-studio/plugin-<name>`; start from the closest
existing package shape (`packages/plugin-rust` is Host-only). `scripts/validate-repo.ts` and
`scripts/lib/generate.ts` enforce the manifest, fragment, row id and project-reference rules; run
`pnpm gen` and `pnpm build` after adding it.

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
repo.

**Scope default.** A change or idea the owner raises is setup-wide: implement it in the repository so
every machine that installs the setup receives it. Machine-local scope only when the owner explicitly asks.

## 7. Change DSH support

`pnpm dsh:update` and default dev/build/test hooks resolve the newest published stable or rc release,
rewrite every DSH/Cordis/Node pin and open floor, then install, build, and run `gen`. CI tests newest
stable or rc. `scripts/update-dsh.ts` owns the pin rewrite.

## 8. Release

**A push without a new version is not a release request.** The pushed tip must bump the shared version from its parent; never add fixes under an already-bumped version. Use one of three channels:

- `X.Y.Z-alpha.N` — optional agent-internal test release, published without owner approval only when the agent needs a deployed build to test unfinished work (for example live rollout on one or more PCs). The owner is not expected to install or test it. Local `pnpm release:prepare --version X.Y.Z-alpha.N` still runs `verify:changed:static` (no affected-module Vitest); push to `main`. CI skips the whole `validate` job, publishes a GitHub prerelease, and closes no issues. Alpha may publish with a blocked Hindsight acceptance report and never counts as delivery completion.
- `X.Y.Z-rc.N` — the agent's final delivery release. Publish without owner approval once at least one change is complete, all changes in `main` are finalized, and the agent has verified and tested the released content itself (no live alpha test active). Local preparation still uses full `verify:changed` and a passing Hindsight acceptance report; while Hindsight still uses its old flow, an explicit owner-requested interim RC commit carrying `Hindsight-Interim-Release: owner-requested` may publish only with a structurally valid blocked report without failed checks; it is not an acceptance pass or verified delivery RC and does not complete delivery; stable still requires a passing report. CI skips `validate` but keeps Hindsight acceptance in the release gate, publishes a prerelease, and closes no issues. The agent's work ends at this verified RC. A defect fix may return to the next unused alpha when deployed testing is needed, or go directly to the next unused same-base RC.
- `X.Y.Z` — stable release only on an explicit owner request naming the published same-base RC. Run `pnpm release:prepare --version X.Y.Z --from-rc vX.Y.Z-rc.N`; the tree may differ from that RC only by deterministic version transforms, release notes, and archive-only OpenSpec records (additions or edits in `openspec/specs/` and `openspec/changes/archive/`, plus active change files deleted only when matched in an archive folder whose exact name is `YYYY-MM-DD-<change>`), and the local stable gate runs with `DSH_SKIP_UPDATE=1`. CI runs full validation—whole Vitest and unconditional composition/installer—then publishes the normal stable release and closes issues; the installer selects stable by default.

Legacy `11.0.0-rc141` remains history; the first release under this format is `11.1.0-alpha.1`. Alpha and RC use the manual version-bump path (automated trailers, tracked notes and recovery stay stable-only). Locally, run `validate:composition`/`validate:installer` only when setup inputs change; stable CI always runs both.
**After every release:** after green CI/release/index, run `pnpm dogfood`, back up profile files, apply released setup in-process via `plugin_manager` (`install_bundle`, released commit spec), and verify version/bundle; never restart/reload or run `install.ps1` from a hosted shell.

## 9. Tests

Vitest covers `packages/*/test/**` and `scripts/test/**`: `pnpm test`, or
`pnpm exec vitest run <file> -t "<name>"` for one test. Tests that load built `lib/**`
output need `pnpm build` first. `pnpm verify:changed` runs only changed module suites; `pnpm test` runs
all.

## 10. CI gate

`.github/workflows/release.yml` is the only CI workflow. `prepare` classifies before DSH lookup: a
main push bumping to alpha/RC skips the whole `validate` job; PRs, ordinary pushes, and plain
dispatches keep affected-module validation; stable runs full validation on `windows-latest`—build,
drift, generation, type-check, lint, whole `pnpm test`, repo validation, and unconditional
composition/installer exercises on the newest compatible DSH. The gate enforces Hindsight on every
route (RC pass or documented interim) and admits stable only after full validation. A lane branch
without a PR gets no run, so local checks are authoritative — narrow per commit/handoff,
`pnpm verify:changed` per batch/release. Any failing required step blocks merge or release; a main
push with an untagged version also publishes.

## 11. Hard rules and gotchas

- **Never clear the Harness home**: never delete, move, or reset `~/.dsh`, `~/.pg0`, `~/.hindsight`,
  or `desktop`; no recursive delete/`git clean -fdx`/`/MIR` outside the workspace; rename instead.
  Clean tests use throwaway `DSH_HOME`; live writes need approval + backup.
- **Capture what you are not fixing now**: file a bug/improvement issue before continuing
  (`gh issue create`, no secrets/session dumps).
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
  (including specs and configs); `validate:repo` rejects them and scans vendored
  `packages/setup/node_modules`.
- **Owner-open files stay out of `.tmp/`** (except answer pages under `.tmp/answers/`); other
  deliverables go in `.dsh/design/`, full path named.
- **LF everywhere.** `.gitattributes` forces `eol=lf` because `gen:check` compares bytes.
- **Markdown is Biome-checked**: run `pnpm exec biome check --write <touched-files>` after editing
  Markdown.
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
- **Enter the worktree you create.** Creating a worktree in any workflow (not only OpenSpec) is not
  entering it: create and switch the session with the worktree tool (`enter_worktree`), verify
  `pwd`/branch or the Environment panel shows that worktree, and only then edit, run commands or
  commit there — never keep working in the main checkout.
- **Concurrent sessions are normal.** Never stash, revert, or commit another session's changes;
  work on your own branch/worktree.
- **Never bypass release validation.** No skip markers or manual publication: only the version
  classifier selects release-only CI for alpha/RC; stable requires full validation and RC keeps its
  Hindsight gate.

## 12. Where to look

| Need                                    | File                                                                             |
| --------------------------------------- | -------------------------------------------------------------------------------- |
| Add/change a plugin, Client slots, HMR  | `packages/plugin-rust/**` (package shape), `packages/*/cordis.fragment.yml`      |
| Setup patch/manifest/vendor generation  | `scripts/lib/generate.ts`, `scripts/generate.ts`                                 |
| Installer, manual install, dogfood      | `install.ps1`, `scripts/dogfood.ts`                                              |
| Release, Pages, version accumulation    | `.github/workflows/release.yml`, `scripts/lib/release-{commit,notes,version}.ts` |
| Requirements, history, owner follow-ups | `openspec/specs/*/spec.md`, `openspec/changes/**`, `release-notes/`              |
| DSH API types                           | `node_modules/@deepseek-ai/cordis`, `node_modules/@deepseek-ai/dsh-client-ui-*`  |

## Language

- Answer in Russian only.
