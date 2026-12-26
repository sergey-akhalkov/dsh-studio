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
  `Unit tests (affected modules)`. Build drift, typecheck, lint, the parity check, repository
  validation, review audit, and the setup/composition validators when affected still run and block
  publication.

Stable releases, pull requests, ordinary pushes carrying an already-bumped rc version, and manual
validation dispatches without `resume_sha` run tests normally. Explicit `pnpm test` and
`pnpm verify:changed` remain available locally. The rc exception is derived from the version and
event; commit markers and manual skip inputs cannot request it.

## Automated daily releases

The optional daily release job (`backlog_release` plus the `release` registry entry, disabled by
default on the designated single machine) drives the same release contract through four Host
actions. The plugin row and job stay disabled until issue #55 is resolved and the prerequisite
backlog automation is verified; installation creates no task. The owner activates only one machine
after a read-only `plan` confirms the baseline, the remote head, the proposed version, the completed
issue set, and no competing release pull request or unfinished release.

- **Shared planner and version policy.** `backlog_release plan` and the implementation job's
  `release` action use the shared release window: the previous published stable GitHub Release tag
  and the pinned `origin/main` commit. Every contribution path in `T...H` counts — direct commits,
  ordinary merged pull requests, automation implementations, archived proposals, changed files,
  documentation, and internal tests — while local unpublished commits and unmerged pull requests
  stay out. Patch covers compatible fixes, maintenance, documentation, and internal tests; minor
  covers a substantive new capability/ADDED requirement or an explicit compatible
  `feat:`/`feature:` declaration; removed capabilities or requirements, explicit breaking
  declarations, unresolved compatibility concerns, or missing canonical attribution block and ask
  the owner to review a major version. While the daily job is enabled, `backlog_implementation
  open-release` is rejected without creating a branch, commit, lock, or pull request; an existing
  competing release pull request defers daily preparation and is reported even on an empty window,
  where the decision remains `no_changes`. Only with daily releases disabled does the
  owner-controlled release pull request path remain available.
- **Notes and prepared tree.** Automated releases carry `docs/release-notes/v<V>.md`: the version
  heading, the plain-text English summary drafted by the skill from Host-supplied evidence, generated
  links to the canonical completed issues, the change and pull-request inventory, direct commits,
  and the `v<previous>...<H>` comparison link. The canonical completed-issue set comes only from
  standalone `Fixes #N` lines in archived proposals; `Refs #N`, incidental mentions, and issues
  labelled `wontfix` or `invalid` are excluded. The summary must be substantive visible English
  prose with at least two common English words; entity-only content including unresolved named
  entities, invisible text, non-English text whose Latin words are only product or technical
  tokens, and a single common English word beside product names do not qualify. The skill supplies
  only plain-text summary text; the Host is the sole generator of the notes structure and every
  link, strips summary headings including setext underlines, thematic breaks, lists, quotes, code,
  HTML, and Markdown, automatic, URL, or email links from drafts, and rejects proposed notes
  carrying them. The Host validates the entire proposed document against the Host-canonical
  rendering for `releaseEvidence(plan, repository)` before commit: a ready `notes` input is accepted
  only when it matches exactly, while raw HTML, content before the version heading, duplicate or
  unexpected sections, Markdown structure or links in the summary, and foreign, absent, or
  misplaced issue links are rejected. Inventory titles and subjects are reduced to one safe
  plain-text line; a pull-request title or commit subject that sanitizes to nothing renders as its
  bare inventory entry (`- #<number>` or the commit SHA line) without a trailing placeholder, and
  the Host and CI validators accept that canonical form. Preparation pins `wontfix`/`invalid`
  exclusions in the `Release-Excluded-Issues` release commit trailer, and CI derives the raw
  completed set from archived proposals added in `Release-Base..Release-Head` through the shared
  range builder, subtracts those pinned exclusions, and enforces the same canonical structure,
  plain-text summary rules, and English-prose requirement, requiring the completed-issue links to
  match that exact set before normal publication and recovery; missing, duplicate, substituted
  same-repository, or foreign links are refused. Repository and GitHub text is untrusted input and
  cannot change the version, authority, links, or allowed files. Preparation runs only in the
  bootstrap-recorded automation checkout under the existing checkout lock and clean-tree preflight,
  defers on a busy lock or a live review, detaches at `H`, runs
  `pnpm release:prepare --version X.Y.Z`, accepts only the approved release outputs (root/package/
  setup manifests, the lockfile, generated plugin and setup outputs, and the intended notes file),
  rejects unexpected, missing, or deleted outputs, and cleans only its own failed preparation.
  Ownership is proven from the planned head and selected version: manifests and the lockfile must
  match their exact version transforms, notes must match Host-written text, and modified generated
  patches or build outputs without an independent expectation from the head are refused and
  preserved for reconciliation rather than restored or deleted. Notes are created exclusively: an
  existing or altered notes file is refused and preserved, and the tree forms only after canonical
  notes bytes are confirmed. Vendored runtime dependency outputs are approved only when they come
  from the installed dependency packages with matching content, so a foreign path such as a
  `debug.js` under a vendored dependency is rejected and preserved rather than claimed or deleted
  as own.
- **Gate and guarded commit.** Preparation and every gate command use the 30-minute release
  command timeout bound (`RELEASE_TIMEOUT_MS`) instead of the two-minute default, covering a full
  `pnpm validate` pass at the configured pool (measured test phase 794 s, whole pass 1026.5 s)
  while preserving caller cancellation and the checkout lock heartbeat. The Host then runs in order
  `pnpm build`, `pnpm validate`, `pnpm reviews:check --all`, `pnpm validate:composition`,
  `pnpm validate:installer`, `pnpm dogfood`, `pnpm gen:check`, and the dry-run `pnpm issues:close`
  against the planned baseline tag, whose issue set must match the plan. A failed or timed-out stage
  creates no commit. The Host stages only
  the approved outputs by explicit path, inspects the staged diff, verifies `git diff --exit-code`
  and `git diff --cached --check`, and creates one commit `release: X.Y.Z` with sole parent `H`,
  the required trailers `Backlog-Release: X.Y.Z`, `Release-Base: v<previous>`, and
  `Release-Head: <H>`, `Backlog-Occurrence: YYYY-MM-DD` for the scheduled daily occurrence used
  by recovery, and `Release-Excluded-Issues: <sorted excluded issue numbers>` when preparation
  excluded `wontfix`/`invalid` issues. The confirmed GitHub App identity authors and commits the
  release, and the validated commit and tree are bound in durable state.
- **Publication and CI ownership.** `publish` reads the enabled flag on entry and again immediately
  before push, checks the prepared commit, sole parent, tree, remote `main` equal to `H`, the
  matching push destination repository, and the absent target tag and confirmed-absent target
  GitHub Release from the complete paginated Releases list for the confirmed repository, including
  drafts (a failed, timed-out, incomplete, or malformed list response, ambiguous CLI
  `release not found` output, or an existing published Release or draft refuses publication without
  pushing or changing the recorded phase), records
  `push_pending` before the external action, and pushes only
  `C:refs/heads/main` over the GitHub App HTTPS URL with the installation token in the environment
  and `push.followTags=false`, with `--force-with-lease=refs/heads/main:<H>` so a different remote
  old object ID is rejected during negotiation; the refspec is not forced, no tags are pushed, and
  no owner credentials are used. A changed remote head invalidates the plan and requires new
  preparation; concurrent pushes cannot publish a stale commit. GitHub Actions owns publication: CI
  classifies the pushed commit, validates automated trailers, version transition, sole parent `H`,
  baseline tag, and tracked notes against the canonical structure and exact issue link set derived
  from archived proposals in `Release-Base..Release-Head` minus the pinned exclusions, and fails on
  a malformed automated commit, missing/substituted/foreign issue links, or a tag pointing at
  another SHA. The same validation applies to verified recovery dispatches. Automated releases
  publish with
  `gh release create ... --notes-file docs/release-notes/v<V>.md --target "$RELEASE_SHA"`, where
  `RELEASE_SHA` is the validated commit produced by the gate (the checked-out event SHA is not
  trusted when recovery runs); manual
  releases keep the existing `--generate-notes` path and the special `v2.0.0` tracked migration
  note. A subsequent ordinary push carrying the same version, whether already released or still
  pending, never publishes it on a different commit, and a malformed or missing notes file refuses
  publication. CI `close-issues` remains the sole automated issue closer after successful
  publication and Release confirmation, with the existing marker idempotency and exclusions for
  closed, `wontfix`, and `invalid` issues.
- **Kill switch, isolation, and lock.** Disabling the `release` job prevents new initiation and
  refuses publication of a previously prepared local commit. An accepted release commit continues
  through CI and `backlog_release status` remains available while disabled for reconciliation. The
  checkout lock is released after the push outcome is reconciled; CI observation does not hold it.
  The owner's working copy and the live Desktop profile are never written by the release automation
  itself; the explicit post-release rollout in Procedure step 8 is the separate agent-owned path.
- **Recovery.** State is `.dsh/backlog/release/state.json` with bounded reports under
  `.dsh/backlog/release/reports/`, updated atomically under a state lock and free of authentication
  material; a corrupt state fails closed. `status` reconciles remote `main`, release commit
  trailers, tags, GitHub Releases, workflow runs, and issue states; missing local state is rebuilt
  from a verified release commit on `origin/main` including its canonical completed issues from
  `Release-Base..Release-Head` minus the pinned `Release-Excluded-Issues`. A
  recovered accepted release anchors the two-hour publication wait at first confirmed observation,
  and a scheduled plan reconciles remote evidence before persisting a new block. A completed release
  stays completed if a released issue is reopened later; when local state is missing, completion is
  confirmed from a successful release workflow or a confirmed recovery dispatch for the original
  release SHA, while an unconfirmed or failed closeout still records `closing_issues` and resumes
  only closeout. A lost
  push response leaves `push_pending` until remote history proves acceptance, then records
  `ci_pending` without a second push. If remote `main` still equals `H` and the commit was not
  accepted, status keeps `push_pending`: recheck `H` and the destination, then an explicit retry of
  `publish` is allowed through the same guards; if remote `main` moved to another commit, stop and
  require a new plan. A failed publication before the target tag or GitHub Release exists records
  `failed` at the `ci` stage with `recoveryStage: publish`; do not amend the release commit or bump
  the version again. Dispatch the `release` workflow manually on `main` with the original release
  commit as `resume_sha` and `resume_stage=publish`: the recovery script re-verifies that SHA is on
  `origin/main`, carries a valid release commit and tracked notes for its version transition, and
  that the expected tag is absent or already points at it with no published Release, then reruns
  the publication, tag/Release creation, and closeout stages for that same SHA. A draft Release is
  not replaced automatically. If the
  expected tag already points at the verified release SHA but the GitHub Release is missing, run
  the workflow manually with the original `resume_sha` and `resume_stage=release`; the recovery
  script validates the commit, version transition, tag target, Release state, and (for
  `close-issues`) issue states and never moves a tag. A tag on another SHA blocks and escalates. If
  the Release exists and closeout is incomplete, status records `closing_issues` and only the
  idempotent closeout stage resumes — no new bump, release, or duplicate comment. If closeout was
  interrupted after its marked comment, the rerun closes the issue without posting again. Status
  separates the original push run from recovery runs by event, SHA, run title/stage, and order: only
  a later successful `workflow_dispatch` recovery whose run name confirms the original release SHA
  and verified stage (`release recovery <sha> <stage>`) supersedes the original failed push run. An
  ordinary validation-only `workflow_dispatch` without `resume_sha`, an earlier recovery run, or
  any unconfirmed failure does not clear the failure and still escalates immediately; a later failed
  original push run never rolls back an already completed release.
- **Monitoring, escalation, and rollback.** The monitor observes releases read-only and calls
  `backlog_release status` for unfinished ones; it never builds, pushes, merges, or initiates a
  release. Explicit failures, compatibility blocks, inconsistent remote state, or a publication
  pending (`prepared`, `push_pending`, `ci_pending`, `published`, `closing_issues`) for two hours
  create at most one escalation issue per incident, identified by a stable hidden marker derived
  from the repository and release identity; repeated checks update only on substantive state change
  and uncertain API calls leave the pending intent for the next marker reconciliation. For rollback
  disable the release job and run sync (or disable the plugin row), retain release state, reports,
  tags, Releases, and comments, reconcile any accepted commit through status and the verified CI
  recovery stage, and downgrade the setup package only through the repository rollback below.

## Procedure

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
