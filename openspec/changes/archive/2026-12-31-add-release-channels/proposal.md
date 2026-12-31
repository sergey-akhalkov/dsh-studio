# Proposal

## Why

The repository treats every version bump as an owner-gated release, and its always-on OpenSpec guidance forbids agents from releasing at all. Testing a fix on one or more PCs therefore requires the owner to approve or perform each release, while the release gate, installer and issue closeout cannot distinguish a throwaway test build from a finished candidate. The owner wants testing releases to be autonomous and stable releases to remain owner-requested.

## What Changes

- Add three release channels: `X.Y.Z-alpha.N` (optional agent-internal test builds used only when a deployed test is needed), `X.Y.Z-rc.N` (agent-released, fully verified final delivery; the agent's work ends at RC), and `X.Y.Z` (stable releases only on explicit owner request naming the source RC).
- Enforce channel-specific gates: alpha skips affected-module Vitest and may publish with a blocked Hindsight acceptance report; RC and stable require the full affected-module gate and a passing Hindsight acceptance report, except an explicit owner-requested interim RC trailer while Hindsight still uses the old flow may publish only with a structurally valid blocked report without failed checks; it is not an acceptance pass or verified delivery RC and does not complete delivery.
- Gate stable promotion on the named published RC of the same base version, verify product-content equality against its tag by applying only the deterministic version transforms while preserving release notes and archive-only OpenSpec records, and exclude automatic DSH dependency updates.
- Publish alpha/RC as prereleases and never close issues from them; alpha never satisfies delivery release, while a verified RC completes the agent's delivery work; issue closeout remains stable-only.
- Keep alpha/RC in the market index for explicit testing installs, but make the installer choose only a stable version by default; prereleases require an explicit version or commit spec, including a local prerelease checkout.
- Make release preparation retry-safe after a generator or gate failure without resetting unrelated working-tree changes.
- Replace the unconditional "never release/direct-push" wording in packaged OpenSpec guidance and the fallback contract with a reference to the project's documented release-channel policy: alpha is optional internal testing, a verified RC ends agent delivery, stable stays owner-requested. PR merge, auto-merge, spec sync and archive stay owner-owned.
- Make `11.1.0-alpha.1` the first release under the new format; legacy `v11.0.0-rc*` tags remain unchanged history.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `daily-release`: define alpha/RC/stable release channels, channel-specific CI gates, prerelease publication, stable-only issue closeout, and the stable-from-RC promotion rule.
- `hindsight-memory`: scope live acceptance to ordinary RC and stable releases; alpha and owner-requested interim RC test releases may publish with a blocked report, and interim RC does not complete verified delivery.
- `portable-setup`: default installer and rerun update selection chooses stable versions; alpha/RC require an explicit version or commit spec.
- `openspec-delivery-flow`: project release policy controls autonomous alpha/RC releases; stable release, PR merge, auto-merge, spec sync and archive remain owner-owned.
- `working-contract-fallback`: external-publication guard applies outside the project's documented release flow; optional alpha and final RC releases under that flow are authorized.

## Impact

Affected: `AGENTS.md`, `scripts/lib/release-test-policy.ts`, `scripts/release-test-policy.ts`, `scripts/release-prepare.ts`, `scripts/check-hindsight-acceptance.ts`, `scripts/validate-installer.ts`, `.github/workflows/release.yml`, `install.ps1`, packaged OpenSpec guidance (`delivery-guidance.md`, `archive-guidance.md`, generated rulebook summaries), `packages/plugin-working-principles/assets/working-principles/contract.md`, related tests and generated setup copies.

Out of scope: reworking the Hindsight owner-run acceptance task 5.2, owner-consent grants for other PCs, the machine-global `~/.dsh/AGENTS.md` live-data rules, DSH dependency prerelease selection, automated release trailers/notes/recovery, and release branches for parallel release trains.
