# Releasing

A push to `main` with an unchanged setup version is not a release request: bump the version in the
pushed commit to release, and do not wait for CI when the local checks pass. The release below is the
whole procedure for that ask.

The **pushed tip commit itself** must change `packages/setup/package.json` (and the shared version) from its parent. Never push follow-up fixes after a version-bump commit under that same already-bumped version: CI classifies the tip against its parent, sees an unchanged version, and skips publish even though validation is green. If fixes are needed after bumping locally, amend/squash them into the release commit, or bump to a fresh patch version in a new tip commit and push that; then let CI tag and publish it.

Each release publishes one artifact: the static plugin market directory (`index.json` plus icons)
that the Discover tab reads. GitHub Pages serves it from the tagged commit, and every listed version
is pinned to that commit. The release also publishes the one-command installer at
`https://raw.githubusercontent.com/sergey-akhalkov/dsh-studio/main/install.ps1`.

Every release ends with the mandatory post-release rollout in step 8: dogfood the released checkout
against a copy of the live `desktop` profile, then apply the released setup to the running desktop
profile in-process through `plugin_manager` without restarting or reloading the app. The owner's
standing instruction authorizes this rollout after each release; `pnpm dogfood` and the profile
backup still come first.

## Prerequisites

- The repository's **Settings → Pages** source is **GitHub Actions**.
- Repository Actions permissions allow the workflow to deploy Pages and list this run's artifacts
  (`actions: read`, `pages: write`, `id-token: write` are declared in the workflow).
- The `github-pages` environment's deployment branch and tag rules allow the `main` branch and tags
  matching `v*`. Without that rule the deploy step is rejected before it starts.
- The release workflow tests the newest published DSH version satisfying the `enginesDsh` range at
  run time, stable or rc. The range floor and the runtime add no matrix entry; a failed lookup fails
  the versions job. `scripts/ci-versions.ts` resolves the matrix, so the workflow does not duplicate
  the range.

## One set, one version

All plugin packages and the setup bundle share one version, and the tag must be exactly
`v<version>`. The release workflow tags the validated commit as `v<version>` from
`packages/setup/package.json`, so a stale version cannot be published under a new tag.

The installer resolves the newest version from the published index at run time, so it needs no
per-release edit. Its standalone copy of the engines range and bundle list is checked against
`dsh.json` by `pnpm validate:repo`; a release therefore cannot ship a stale installer.

## Release candidate test policy

An rc release is a `main` push whose tip changes the shared version to an rc prerelease (`-rc`,
`-rc1`, `-rc.1`, and case variants), or a recovery dispatch naming that release commit. These runs
skip only the affected-module Vitest step:

- locally, `pnpm release:prepare --version X.Y.Z-rcN` runs `pnpm verify:changed:static`
  (`typecheck`, `lint`, `build`, `gen:check`, `validate:repo`) instead of `pnpm verify:changed` and
  does not invoke `scripts/affected-tests.ts`;
- in CI, the policy decided in the `versions` job sets `skip_tests=true`, and the validate job omits
  `Unit tests (affected modules)`. Build drift, typecheck, lint, repository
  validation, and the setup/composition validators when affected still run and block
  publication.

Stable releases, pull requests, ordinary pushes carrying an already-bumped rc version, and manual
validation dispatches without `resume_sha` run tests normally. Explicit `pnpm test` and
`pnpm verify:changed` remain available locally. The rc exception is derived from the version and
event; commit markers and manual skip inputs cannot request it.

## Procedure

There is no daily release job or scheduled release tool in the setup; prepare every release
explicitly with the steps below.

A release covers a batch. Implement every planned change with the scoped checks first. For an
authorized stable release, `pnpm release:prepare` runs `pnpm verify:changed` on the prepared tree:
repository-wide typecheck, lint, build, `gen:check` and `validate:repo`, plus Vitest only for the
workspace modules whose code changed since `origin/main`. For an rc release it runs
`pnpm verify:changed:static` and skips the affected-module Vitest step; CI applies the same rc rule
from [Release candidate test policy](#release-candidate-test-policy). Version-only manifest and
lockfile edits are ignored, so bumping the shared version does not rerun unrelated plugin suites.
Stable CI runs the same affected-module selection on the pushed commit and repeats the
repository-wide static checks; `validate:composition` and `validate:installer` run only when setup
or composition inputs changed, including on an rc release.
Use `pnpm test` or `pnpm check` for the full suite when shared root configuration changed or when
you explicitly want every module. Release once at the end, never once per change, so no time is
spent waiting on a release that the next commit will replace. Run tests with `VITEST_MAX_WORKERS`
unset so the configured four-worker pool applies: a timing failure goes back to the suite that owns
it (rerun the file at the same cap with `--retry=0`), not to a lower worker cap.

**Affected-module validation cannot be skipped for a hotfix or recovery, except by the automatic rc
rule above.** No `[skip-validate]`/`[skip-tests]` commit markers, manual skip inputs, unconditional
full-suite reruns, or manual tag/Release publication. Every changed module outside an rc release
still runs its suite; any other failed or skipped validation blocks publication; recovery resumes
only a previously validated release SHA, and an rc recovery dispatch also skips Vitest. Hotfixes
follow the same procedure as any release.

1. Start from a clean, up-to-date `main`.
2. Bump every package at once:

   ```sh
   pnpm release:prepare --version X.Y.Z
   ```

3. Review `git status --short` and stage exactly the prepared version and generated tree. After a
   clean start these are the only expected changes; do not use a blind `git add -A` when unrelated
   files exist:

   ```sh
   git add package.json pnpm-lock.yaml packages/*/package.json packages/setup
   ```

4. Build and validate the affected modules (already run by `release:prepare` on the prepared tree as
   `verify:changed` for stable or `verify:changed:static` for rc), then confirm no tracked file
   changed after the prepared index (CI enforces the same two checks).
   Run the composition and installer validators only when setup or composition inputs changed; on a
   Windows machine with a Desktop profile, dogfood the installer against a copy of that profile when
   those inputs changed:

   ```sh
   pnpm verify:changed          # stable
   pnpm verify:changed:static   # rc: skips affected-module Vitest
   pnpm validate:composition
   pnpm validate:installer
   pnpm dogfood
   git diff --exit-code
   pnpm gen:check
   pnpm issues:close
   ```

   `git diff --exit-code` compares the worktree against the staged prepared tree, so it reports only
   changes introduced after staging; `pnpm gen:check` catches generated drift. If the build or
   validation legitimately updated a tracked artifact, review it, stage it, and repeat the check
   until the diff is clean.

   `pnpm issues:close` is the pre-tag dry run of the release closeout: it prints every still-open
   issue an archived change since the previous stable release tag names with `Fixes #<n>`, and
   closes nothing.

5. Commit the checked index (version, `packages/setup` manifest, vendored copies, and build output),
   then push the commit; this is the release request:

   ```sh
   git push origin main
   ```

   The same CI run validates the pushed commit (for an rc release, the static checks without
   affected-module Vitest) and, because `v<version>` has no tag yet, tags it, deploys Pages, creates
   the GitHub Release, and closes the fixed issues. Do not push a tag by hand.

6. Read the release workflow result. The run that validated the commit publishes it, so there is no
   second gate. The publish job fetches the previously published index, merges the new version into
   it, generates the market directory, and deploys that directory. Before uploading, it lists the
   non-expired `github-pages` artifacts of the current run: a single artifact from an earlier failed
   publish attempt is reused without a second upload, no artifact uploads a new one, and more than
   one fails with a manual-cleanup message (the workflow never deletes artifacts). After the upload
   or reuse, it polls the run's artifacts for up to 60 seconds until exactly the expected artifact
   id is visible, and only then deploys. A rerun after a failed publish therefore needs no manual
   artifact cleanup. The deployment step is last: any earlier failure leaves the previously
   published index untouched. The `release` job then creates the GitHub Release for the tag, after
   the deployed index, with notes GitHub generates from repository history; the release job's only
   permission is `contents: write`, and a rerun for an existing Release leaves it unchanged. Only
   after both jobs succeeded the `close-issues` job closes every issue the release fixed, commenting
   the tag, the Release URL, and the archived change. A failed publication or a missing Release
   therefore closes nothing; if the closeout job itself fails, re-run that job — it posts no second
   comment and never moves the tag.
7. Verify the published index responds with a direct `200` over HTTPS, lists the setup bundle and
   the plugin bundles, and retains the previous versions:

   ```sh
   curl -sS -o index.json -w '%{http_code}\n' https://sergey-akhalkov.github.io/dsh-studio/index.json
   ```

   Then add the URL in Discover and confirm the entries and their source commits.

8. **Dogfood and roll out the released update to the live desktop profile — mandatory after every
   release.** Once the release workflow, tag, GitHub Release and published index are green:

   a. Run `pnpm dogfood` from the release checkout. It verifies `install.ps1` against a throwaway
   copy of the live `desktop` profile and proves the live profile is unchanged.
   b. Back up the live profile's `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, and
   `cordis.patch.yml` under `~/.dsh/.dsh-studio-backups/release-v<version>-<timestamp>/` before
   writing the live profile.
   c. Resolve the full commit SHA of tag `v<version>` (`git ls-remote --tags origin v<version>` or
   `gh release view v<version>`), then call `plugin_manager` with `action: "install_bundle"` and
   `target: "github:sergey-akhalkov/dsh-studio#<release-commit>&path:/packages/setup"`. This
   updates the profile dependency and activates `@dsh-studio/setup` in-process through the
   running Host; do not run `install.ps1` from a hosted shell and do not restart or reload the
   app.
   d. Verify the live profile: its `dependencies."@dsh-studio/setup"` spells the released commit,
   `@dsh-studio/setup` is last in `dsh.profile.bundles`, the installed
   `node_modules/@dsh-studio/setup/package.json` version equals `<version>`, and
   `plugin_manager` `list_bundles` reports it enabled at `<version>`. Report the applied version
   and verification in the release reply.
   e. If pnpm reports `ERR_PNPM_UNEXPECTED_STORE` because the global `store-dir` changed after the
   profile was installed, keep the backup, run `pnpm install --force --frozen-lockfile` inside
   the live profile to relink `node_modules` to the current store, then retry step c. Never edit
   `.modules.yaml` by hand.

9. Confirm the released installer still installs the new version: run a downloaded copy of
   `install.ps1` (no checkout beside it) against a throwaway profile once fresh and once over the
   previous release, then check the installed setup version and the new plugin rows. For `v2.0.0` the
   previous release is a legacy profile, which the installer refuses by design: verify a fresh install
   plus the documented legacy refusal and migration instead, and keep the ordinary update check for
   later same-scope releases. This is the
   verification run for the installer, not a per-release edit: the script resolves the newest version
   at run time, so only a `dsh.json` change, an installer behavior/option change, or a new
   shipped/registry bundle requires editing it.

## Backfilling the tag that predates the Release job

The `release` job publishes future tags only. The latest tag created before the job landed has no
Release, so a maintainer creates that one once from an authenticated checkout on the merged `main`:

```sh
gh release create vX.Y.Z --generate-notes --verify-tag --latest=false
```

`--verify-tag` refuses a tag that does not exist, so the command can never create one. A newly
published Release would otherwise become Latest; `--latest=false` keeps the newest version as Latest,
and an earlier backfill that took the badge is corrected with `gh release edit v<newest> --latest`.
Older tags stay unreleased: the Release names the version a reader is considering installing, and a
changelog for every historical commit is history nobody needs to review.

## Refreshing the vendored Ponytail prompt

`packages/plugin-ponytail` vendors the upstream prompt (skill, rules file, license) from one pinned
Ponytail release. Refreshing it is a deliberate step before a normal release, never a runtime fetch:

1. Run the update script for the upstream version:

   ```sh
   pnpm ponytail:update --version X.Y.Z
   ```

   It resolves the `vX.Y.Z` tag to a commit (the GitHub tag API, falling back to the npm release
   `gitHead` when an unauthenticated GitHub lookup is rate-limited), downloads the three files from
   that commit, validates their shape and line endings, and rewrites
   `packages/plugin-ponytail/assets/ponytail/` plus `ponytail.lock.json`. A failed fetch or validation
   leaves the previous pin untouched, and running the same version again is byte-identical.

2. Review the diff of all three vendored files and the lock together. The lock's SHA-256 values must
   change exactly with the files.

3. Regenerate, rebuild, and check the provenance before starting the release procedure above:

   ```sh
   pnpm gen
   pnpm build
   pnpm exec vitest run scripts/test/ponytail.test.ts scripts/test/ponytail-lock.test.ts
   ```

   The refresh belongs in the release commit, so a newer upstream prompt ships as a new set version.
   The release procedure's `pnpm verify:changed` on the prepared tree is the batch gate; `pnpm gen:check`
   keeps the setup bundle's vendored copy in step, and the provenance test fails if the assets and
   the lock disagree.

## Version accumulation

The index is regenerated from the tagged commit, so the previously deployed document is the only
record of older releases. The publish job downloads it with `scripts/fetch-previous-index.ts` and
passes it to `scripts/generate-market.ts --previous`. The generator keeps every earlier version of
each currently published package — preserving its commit, publish time, and engine range — and adds
the version being released. A missing previous document is the expected first release; an unreadable
or invalid one fails the job so the previous deployment stays in place.

Version accumulation applies only to packages still published by the current release. A package
absent from the current workspace is withdrawn from the next generated index together with every
previously listed version, and its icon is not copied into the publication artifact. Continuing
packages keep accumulating their eligible history; earlier setup versions retain their original
immutable source references even when their historical distribution contained a now-withdrawn plugin.

## Rollback

The Pages artifact of an earlier successful run still names its own tag. Re-run that release run
from the Actions history to redeploy its artifact; do not move or reuse a tag for a different commit.

## When DSH changes

DSH releases no longer need a hand-written version bump. `pnpm dsh:update` (and the default dev,
build, typecheck, and test hooks) resolves the newest published stable or rc `@deepseek-ai/dsh`, rewrites every owning
manifest and the open `enginesDsh` floor, installs the lockfile, builds, and regenerates the setup.
Alpha and beta releases stay opt-in; pass `--version X.Y.Z` to pin a specific target for a release
test. The validate and release workflows derive their DSH matrix from the `enginesDsh` range at run
time, so a newer stable or rc enters CI without a workflow edit.

`dsh.json.runtime` is the baseline last synced, not a compatibility ceiling. The open floor admits
newer DSH runtimes without a setup release; if an API change breaks a plugin, `pnpm dsh:update` makes
the fresh baseline visible and the fix ships as a new set version. `installBundles` lists still need
an edit when the shipped optional bundle set changes; `pnpm validate:repo` keeps them in sync with
the installer.

Never patch an already-published tag to follow a DSH update: publish a new version. If a user pinned
an older set below the open floor, DSH refuses it on an incompatible runtime by design.
