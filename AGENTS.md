# AGENTS.md

Operating guide for coding agents in **dsh-studio**: a portable, installable DeepSeek Harness (DSH)
setup. It is the source of truth for one setup bundle, the individual plugin bundles it contains, a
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

Supported DSH today: the `enginesDsh` range **>=0.2.2-rc.2 <0.3.0** (`dsh.json`); anything
outside it is refused. Toolchain: Node **>=24.18.0 <25**, pnpm **11.28.5**.
Repo package version: one version for all packages; `pnpm release:prepare` sets it and
`package.json` is authoritative.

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

Intermediate commits and lane handoffs run narrow checks; `pnpm verify:changed` covers an integration
batch or release, running only modules whose code changed since `origin/main`. The gate runs at the
configured pool (`VITEST_MAX_WORKERS` unset); timing failures return to their suite, never a lower cap.
**Never build while a live review runs**: a dev-host reload interrupts (`host process ended`) and
drops the gate. Batch fixes, build once, then review, and resume after reload.

**Overlap heavy commands with independent work.** Before launching any build, check, gate or other
heavy command, list the parallel work it can overlap; launch it in the background and immediately
advance independent ready work — start due reviews on ready committed tasks, delegate independent
checks, or prepare docs/bookkeeping. Never sit idle or just wait on the handle. Never start a live
review on moving or uncommitted inputs, edit reviewed inputs during a review, or run a build/gen while
a live review runs; observe background handles instead of polling.

## 3. Repository map: handwritten vs generated

- **Handwritten**: plugin sources and metadata, `scripts/**`, `docs/**`, `README.md`, `dsh.json`,
  `openspec/**`, and `install.ps1` (carefully).
- **Generated, never hand-edited**: plugin `cordis.patch.yml` (`pnpm gen`), `lib/**` (`pnpm build`),
  `packages/setup/{package.json,cordis.patch.yml,node_modules/@dsh-studio/**}` (`pnpm gen`),
  `market/**` (CI release), vendored Ponytail/OpenSpec assets (their update scripts).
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
tasks) -> **sync** deltas into main specs -> **archive**. Use the packaged OpenSpec skills (shipped by
`@dsh-studio/plugin-openspec`) when available, otherwise follow the same flow manually. A behavior
change that touches a documented requirement updates its delta spec and design rationale in the same
change.

When task review is owned, the unit is the lane: a `tasks.md` level-2 section with any checked task
lacking a current `PASS` is one run over its checked tasks (a task outside a section is per-task),
and every due lane starts at once. Only a current `PASS` ends a unit at the threshold; a spec review
binds the plan, and `integration-review` is required for the agent archive. On a
live worktree, restore snapshots or defer writes; a user stop wins over every gate
and revokes its gate messages. Stop mid-task with a `workflows` `note`, not a tick; a code-changing
turn without the record is refused ([docs/workflows.md](docs/workflows.md)).

**Review threshold.** Only a reproduced in-envelope P0 blocks, on every round and scope; P1
observations never block a `PASS`. Each unit gets one initial review plus at most one repair and
re-review: fix P0s in the shared repair order, defer P1s in local records without editing reviewed
inputs, and send a surviving P0 back to design or park the change. Only a current `PASS` approves
and engine eligibility stays uncapped. Move P1s to the
archived change's `issues.md` only after archive and any dependent managed merge.
Rubric and repair order: [docs/workflows.md](docs/workflows.md#review-severity-rubric).

**Review and gate ownership.** `workflows` owns every review and gate close; `goal-continuity` keeps
its row and checkpoint legacy source, and a legacy behavior moves to `own` only after the tracked
parity report passes (`--check` in the release gate). Rollback is a version downgrade
([migration](docs/workflows.md#migration-and-rollback)).

A checked task needs committed `openspec/changes/<change>/reviews/<taskId>.json` PASS; `archiveGate:
true` also needs a current integration PASS covering conflicts. Each change has its
branch/worktree: merge lanes, review tasks in lane worktrees, run `integration-review` once
tasks, approvals, spec PASS, lanes and index settle. Reassign spare capacity until needed. Clean
merge/base/archive keeps the PASS; a new conflict needs a fresh PASS.
Before managed merge call `workflowsMergeGate.authorize({workspace,change,branch,base})` for exact
pair; stale evidence or moved heads execute nothing; archive click grants no merge permission. Audit
`pnpm reviews:check --change <name>` / `--all`; hook `pnpm hooks:install`. See
[docs/review-approval.md](docs/review-approval.md) and
[docs/contributing.md](docs/contributing.md#review-approval-and-the-archive-gate).

## 6. Change owner defaults

Edit `packages/setup/defaults.yml`, then `pnpm gen`, commit the regenerated
`packages/setup/cordis.patch.yml`, and run `pnpm validate:repo`. A patch replaces the whole `config`
object, so restate every option; machine-local values belong in the profile patch, never in this
repo. Detail: [docs/contributing.md](docs/contributing.md#change-owner-defaults).

**Scope default.** A change or idea the owner raises is setup-wide: implement it in the repository so
every machine that installs the setup receives it. Machine-local scope only when the owner explicitly asks.

## 7. Change DSH support

Bump `enginesDsh` in `dsh.json`, `install.ps1`'s `$DshEngineRange`, every plugin's `engines.dsh`, and
the client devDependencies together, then `pnpm gen`, scoped checks, and release. The range is the
installer's only allowlist; in-range updates need no list edit.
Detail: [docs/contributing.md](docs/contributing.md#change-dsh-support).

## 8. Release

**A push without a new version is not a release request.** The pushed tip must bump the shared version from its parent; never add fixes under an already-bumped version. After a green affected-module gate: `pnpm release:prepare --version X.Y.Z` (bumps, `gen` + `verify:changed`), stage, `git diff --exit-code`, commit, push; CI tags `v<version>` and publishes. Run `validate:composition`/`validate:installer` only when setup inputs change.
**After every release:** after green CI/release/index, run `pnpm dogfood`, back up profile files, apply released setup in-process via `plugin_manager` (`install_bundle`, released commit spec), and verify version/bundle; never restart/reload or run `install.ps1` from a hosted shell ([procedure](docs/releasing.md#procedure)).

## 9. Tests

Vitest covers `packages/*/test/**` and `scripts/test/**`: `pnpm test`, or
`pnpm exec vitest run <file> -t "<name>"` for one test. Tests that load built `lib/**`
output need `pnpm build` first. `pnpm verify:changed` runs only changed module suites; `pnpm test` runs
all. Detail, including local live acceptance and Workflows-view checks:
[docs/contributing.md](docs/contributing.md#tests).

## 10. CI gate

`.github/workflows/release.yml` is the only CI workflow: a push to `main`, a PR, or dispatch runs
build, drift, typecheck, lint, affected-module vitest, repo validation, and setup/composition
validators when needed on `windows-latest`; a lane branch without a PR gets no run, so local checks
are authoritative — narrow per commit/handoff, `pnpm verify:changed` per batch/release.
A main push with an untagged version also publishes; any failing step blocks the merge or the release.
Matrix, step list, and local reproduction:
[docs/contributing.md](docs/contributing.md#ci-gate-what-blocks-a-merge).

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
  commit; exception: `plugin-codex-subagent/lib/**` follows its fork patch/rebase.
- **Vendored Ponytail/OpenSpec assets are generated** (`packages/plugin-{ponytail,openspec}/assets/**`,
  `*.lock.json`): refresh with `pnpm ponytail:update` / `pnpm openspec:update --version X.Y.Z`.
- **`packages/setup` is outside the pnpm workspace on purpose**: never add it or run installs inside
  (pnpm would prune the tracked vendored `node_modules`).
- **No install-time scripts** in any published manifest; prebuilt `lib/` ships.
- **`engines.dsh` must be byte-identical to `dsh.json` -> `enginesDsh`**, and `install.ps1`'s
  `$DshEngineRange` plus both bundle lists stay in sync with `dsh.json`; `validate:repo` enforces it.
- **Row ids are global**, match `^dsh-studio-...$`, and are unique. Fragments mount only their own
  package except the approved `@deepseek-ai/dsh-mcp-client` adapter; Serena is guidance-only with
  its server from `dsh-studio-mcp-lazy`.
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
- **Concurrent sessions are normal.** Never stash, revert, or commit another session's changes;
  work on your own branch/worktree. A write that discards a live review: rerun it.
- **A plugin that freezes ordinary sessions is a P0.** A hang fix must reproduce and re-verify the
  full tool/turn lifecycle across sessions with a large store and held lock. Workflows changes must be developable and reviewed with its live plugin off, never
  through its own gates. Detail: [docs/workflows.md](docs/workflows.md).
- **Never bypass release validation.** No skip markers or manual publication: every changed
  module runs its validation; shared root changes run the full suite.

## 12. Where to look

| Need                                    | File                                                                                     |
| --------------------------------------- | ---------------------------------------------------------------------------------------- |
| Add/change a plugin, Client slots, HMR  | [docs/plugins.md](docs/plugins.md), `packages/plugin-rust/**` (package shape)            |
| Setup patch/manifest/vendor generation  | [docs/setup-composition.md](docs/setup-composition.md), `scripts/lib/generate.ts`        |
| Installer, manual install, dogfood      | [docs/install.md](docs/install.md), `install.ps1`, `scripts/dogfood.ts`                  |
| Release, Pages, version accumulation    | [docs/releasing.md](docs/releasing.md), `.github/workflows/release.yml`                  |
| Requirements, history, owner follow-ups | `openspec/specs/*/spec.md`, [docs/openspec-status.md](docs/openspec-status.md)           |
| Reviews, Codex fork                     | [docs/workflows.md](docs/workflows.md), [docs/codex-subagent.md](docs/codex-subagent.md) |
| DSH API types                           | `node_modules/@deepseek-ai/cordis`, `node_modules/@deepseek-ai/dsh-client-ui-*`          |

Troubleshooting and reference table:
[docs/contributing.md](docs/contributing.md#troubleshooting).

## Language

- Answer in Russian only.
