# Proposal

## Why

Alpha and RC release commits still spend CI time on validation that does not publish or affect installability. Stable releases have the opposite gap: a version-only promotion can select no affected tests and skip composition and installer exercises. Prerelease publication should stay fast while every stable release runs the complete validation.

## What Changes

- Classify the CI validation route before resolving the DSH matrix or starting validation. A main-branch release commit that changes the shared version to alpha or RC uses release-only CI. A stable release commit uses full validation. Pull requests, ordinary pushes without a version change, and non-release dispatches keep affected-module validation.
- Skip the entire `validate` job for alpha and RC releases. The fast route does not resolve the DSH matrix, build committed runtime, check drift or generation, type-check, lint, run Vitest, validate repository scans, compose a profile, or exercise the installer.
- Keep the release procedure unchanged: determine the release commit and channel, enforce the existing Hindsight acceptance policy, generate and deploy the market index, create the tag and GitHub prerelease, and leave issue closure stable-only.
- Change the release gate dependency so a fast prerelease can reach publication without validation, while a stable release can publish only after successful full validation.
- For stable releases, run the entire configured Vitest suite instead of the affected-module selection and run composition and installer validation unconditionally. Existing build, drift, generation, type-check, lint, repository, Hindsight, publication, and closeout checks remain required.
- Update the release, market, and portability requirements plus repository guidance to distinguish stable validation from prerelease publication.

Out of scope: local `pnpm release:prepare` checks, post-release dogfood, installer selection behavior, prerelease recovery dispatch, and adding an installation smoke test to the fast route.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `daily-release`: adds channel-aware CI validation routing and keeps Hindsight acceptance by channel while requiring complete stable validation.
- `plugin-market`: publication and GitHub Release gates distinguish stable full validation from prerelease release-only publication.
- `portable-setup`: stable releases require reproduced runtime and install exercises on the newest compatible DSH; prereleases preserve the committed runtime and declared compatibility without those CI exercises.

## Impact

- `.github/workflows/release.yml` and the CI validation-policy script and tests.
- `openspec/specs/daily-release/spec.md`, `openspec/specs/plugin-market/spec.md`, and `openspec/specs/portable-setup/spec.md`.
- `AGENTS.md` release and CI guidance.

No package runtime code, installer behavior, gate classification scripts, Hindsight scripts, market generator behavior, or dependencies change.
