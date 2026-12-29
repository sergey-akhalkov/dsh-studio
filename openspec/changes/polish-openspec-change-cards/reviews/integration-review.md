# Integration Review

- **Change**: `polish-openspec-change-cards`
- **Reviewer**: fresh independent read-only `subagent` session `integration-reviewer-cards`
- **Final reviewed tree**: `954974bd1` (UI source `2cc42fa3d`, generated bundle `f73cc36d6`, test
  and evidence repairs `2366af19d`, spec-review refresh `954974bd1`)
- **Verdict**: PASS

## Findings and closure

The initial integration review at `57664bfd6` returned two blocking findings:

1. `reviews/conformance.md` cited checks that did not exist (narrow-width tests, focus-ring
   contract, title/screen-reader checks for `6/9`, live visible percentage updates), misstated the
   complete-card gate title, and misattributed stop-propagation coverage. Closed at `2366af19d`:
   added the real narrow/focus test, added visible `100%`/`0%`/`66%` assertions and stale `33%`
   rejection to live tests, added exact title and visually-hidden count assertions for `6/9`, and
   corrected every matrix citation. Rendered evidence now includes 360px narrow check and host
   focus-ring capture.
2. The rendered fixture used approximate theme tokens and incorrect Button rules, and design/tasks
   called the `--dsw-font-m-18` token an 18px type. Closed at `2366af19d`: fixture now embeds the
   installed host's resolved light/dark tokens, exact `Button.module.css` rules and host
   `:focus-visible` rule; PNG/GIF evidence regenerated at 692px dark/light, 360px narrow, focus and
   hover; README/conformance/design/tasks name the token and its actual installed-host
   `16px/28px` value. The spec reviewer confirmed PASS remains valid at `2366af19d`.

The fresh re-review at `954974bd1` reported PASS with no remaining blockers. It verified the
360×900 narrow evidence (`innerWidth`/`clientWidth`/`scrollWidth` 360, zero offscreen buttons, five
rows, all gutters/facts), the focus-ring capture and host rule, the exact token/Button values,
source and generated-bundle consistency, and the full-gate report (`3632 passed`, 5 skipped). The
reviewer noted one non-blocking stale count `3631` in the conformance table; it is corrected to
`3632` in this review-record commit. Bookkeeping/review-record changes do not invalidate the PASS.

The reviewer remained read-only and did not rerun write-producing checks or Edge captures. At the
time of that review, 2.5 was complete, 2.6 GIF was stored under `reviews/ui/` for attachment, and
2.7 awaited the owner's release decision; the owner then authorized a direct release, recorded
below and in `reviews/release.md`, while spec sync/archive remain owner-owned.

## Release-base refresh

- **Commit**: `b5552be64d1178ebd16b55d32489f61a2621cdd9` (`release: v11.0.0-rc100`)
- **Base**: `origin/main` at `1cf87373607a6647ee8d49ffdac7d7d84b64c4ae` (`v11.0.0-rc99`), merged in
  `2b00fe2a5` with no conflicts
- **Reviewer**: same independent read-only `integration-reviewer-cards` session
- **Verdict**: PASS

After the base merge and version bump, the merged tree passed `pnpm check` (277 passed / 1 skipped
test files; 3647 passed / 5 skipped tests). The reviewer checked `git diff 954974bd1..b5552be64`,
confirmed no substantive card-polish change was invalidated: main's rulebook update was already
reviewed separately, the card UI/CSS/helpers/tests and rendered evidence are unchanged, generated
`lib/client.js` and the setup-vendored copy are identical and contain the card changes, and all
package/lockfile/setup versions are consistently `11.0.0-rc100`. No blockers remained.

## Follow-up tweak refresh

- **Commit**: `b5095d380` (based on `fd05f49a1`, `v11.0.0-rc101`)
- **Reviewer**: same independent read-only `integration-reviewer-cards` session
- **Verdict**: PASS

The owner asked to drop the visible `TASKS` caption under percentages and restore total task
counts on the `tasks` navigation entry. `ChangeGutter` no longer renders the label element or CSS
rule; `changeNav` renders `tasks N` when a total exists. Tests updated (panel 233 passed; full
`pnpm check` 277 passed / 1 skipped files, 3648 passed / 5 skipped tests), delta/design/proposal/
tasks/conformance refreshed, fixture PNG/GIF regenerated from the exact current `PANEL_CSS` and
host tokens, and generated bundles refreshed. The reviewer verified no stale caption/total wording
remains and reported PASS with no blockers. The follow-up was later released as `11.0.0-rc103`
after the owner's explicit release request and another base refresh, recorded below.

## Follow-up release-base refresh

- **Commit**: `d131b1e524c09d27b4a6766518d5cacdabf1efa6` (`release: v11.0.0-rc103`)
- **Base**: `origin/main` at `10c771b64d8ed8ff00ea840cc78cc15ca87255c0` (`v11.0.0-rc102`), merged
  in `6dac5c1ba` with no conflicts
- **Reviewer**: same independent read-only `integration-reviewer-cards` session
- **Verdict**: PASS

The merged tree passed `pnpm check` (277 passed / 1 skipped test files; 3649 passed / 5 skipped
tests). The reviewer verified the card tweak source/tests/evidence were unchanged since
`b5095d380`, main's changes were limited to reviewed remote-agents code and version bumps,
generated bundles are consistent, and all package/lockfile/setup versions are `11.0.0-rc103`.
After rc102 CI succeeded, the release was pushed, CI/publish/release/close-issues succeeded,
dogfood passed, the profile was backed up and rolled out via `plugin_manager` to `11.0.0-rc103`.
