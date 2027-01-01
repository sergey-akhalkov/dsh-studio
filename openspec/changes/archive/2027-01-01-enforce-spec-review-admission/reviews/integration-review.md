# Integration Review

- **Change**: `enforce-spec-review-admission`
- **Latest completed review**: fresh read-only `subagent_codex` session
  `int-review-stages-final` on `2f0c7b2640534fe4da1c3725fefe55764225b832` (code
  `324c50553fdba6216b5ecb30d2493de1763c1fc2`; final merged rc124 tree plus evidence/gate docs):
  **PASS**, reported below. Round 8 on `ca10d1ffe` (code `3af467c7c`) had PASS for the original
  admission/approved-E scope; round 9 covers the owner's official-stage and two-PR follow-up.
- **Current tree**: fresh `origin/main` rc124 (`4cabd98a2ac6a3b11fae3e40e6b69bf073842aab`) merged at
  `87e19df5e6c3d0120f4e3f212faf0f82ad26fb40`; source `81e0f36cc` plus guidance fixes `4e95f6195`
  and `2a0d2ccd8`, formatter-only `324c50553` in `review-admission.ts`, outputs `aaa73df06`,
  evidence/gate commit `2f0c7b264`. Guidance is **11263 ≤ 11264 bytes** with the plan-only and
  separate implementation-PR gates; main-only OpenSpec changes were formatting in `src/host/index.ts`
  and package version/dependency updates, with no client/guidance change.
- **Implementation author**: `lead`. Prior integration rounds:
  `integration-reviewer-admission` (on `44f277355`), `integration-reviewer-admission-2` (on
  `2bbdbe112`), `integration-reviewer-admission-3` (on `6849c760a`, GAP for visual evidence only),
  `integration-reviewer-admission-4` (on `7e0a47682`, FINDINGS below),
  `integration-reviewer-admission-5` (on `cc54b48a6`, one stale visual frame, corrected below),
  `integration-reviewer-admission-6` (on `f2c90697e`, PASS below),
  `integration-reviewer-admission-7` (on `fb52e77e5`, Planning tab overflow, fixed below),
  `integration-reviewer-admission-8` (on `ca10d1ffe`, PASS below),
  `int-review-stages-final` (on `2f0c7b264`, PASS below).

## Functional closure

- Persisted explicit `unavailable`/`draft`/`cancelled` overlays are stored in the plugin-private
  overlay JSON store, restored into a fresh gate after reload, take priority over a historical
  replayed `reviewing` attempt, and clear only for the affected session/workspace/change on
  retry/PASS/archive/reset. Regression tests cover A → B → A replay, repeated rebuild, two-session
  isolation and cancel-before-reload with an open reviewer call (`review-gate.test.ts`).
- The Host archive callback passes the canonical workspace; `ReviewGate.archiveChange` clears
  bindings/overlays only for that workspace + change, preserving a same-named change in another
  workspace and its managed-edit guard (`archives one workspace change without clearing a
  same-named change in another workspace`).
- Session-less panel reads require a canonical workspace matching a live Host session; they expose
  canonical admission plus separate Host availability without an overlay, and refuse unknown
  workspaces (`change-list.test.ts`).
- Integration currentness excludes `reviews/**` and change-directory delivery evidence outside plan
  inputs, covering committed and untracked evidence (`life-line.test.ts`).
- The repository's own `reviews/spec-review.md` uses the portable single bare-SHA `Reviewed Commit`
  + `Session` field format; the shipped parser accepts it and `readCanonicalAdmission` returns
  `pass` (`review-admission.test.ts`); delivery guidance documents the format within 11264 bytes
  (11233 after merge resolution).
- Lane-1/2/3 records include their post-PASS delta reviews. The live audit fixed dock registration
  (`id` rather than `key` for the list slot) and life-line style mounting in `914a2f11f`; a fresh
  lane-3 delta review passed on `cc451d829`.

## Review round history

### Round 3 — visual GAP (on `6849c760a`)

`integration-reviewer-admission-3` returned **GAP** because rendered/interaction and GIF evidence
was missing; all functional and documentary findings were closed. The isolated dev-host Host route
worked, but the OpenSpec client did not mount because the list-slot registration used `key`
instead of `id`; that was fixed in `914a2f11f` and live captures were produced.

### Round 4 — three visual findings (on `7e0a47682` / code `cc451d829`)

`integration-reviewer-admission-4` returned **FINDINGS**:

1. Life line styles referenced unsupported `--dsw-alias-*` tokens
   (`border-default`, `radius-m`, `bg-subtle`, `label-warning`), so borders/backgrounds and
   warning/error distinction were missing in `findings.png` / `unavailable.png`.
2. The panel gate step list used a wrapping flex row with outer markers, so step numbers overlapped
   the previous labels in wide and narrow captures.
3. A complete PASS change showed “Apply is enabled” although Apply is replaced by Archive.

All three were fixed in `5e1b3be5c`:

- Styles now use supported DSH tokens (`border-l2`, `radius-md`/`sm`, `bg-layer-1`,
  `bg-module-platform`, `state-warn-primary`, `state-error-primary`,
  `state-success-primary`, `state-business-primary`, `button-primary-fill`/`hover`,
  `label-primary-foreground`), restoring visible container borders/background, warning/error/done
  colors and primary button fill.
- `.dsh-openspec-gate-steps` is a vertical `flex-direction: column` list with 4px gap and 18px
  marker padding, so `1. Full plan`, `2. Independent review`, `3. Plan and Apply` no longer overlap.
- `ChangeView` uses new `review.completeCopy` (“Current independent spec review PASS; all tasks are
  complete, so Archive is available.”) when current PASS and tasks are complete; incomplete PASS
  keeps `review.passCopy`. `test/panel.test.ts` has a regression test for the complete state.

The owner additionally required the life line to match the Chat/composer column width instead of
spanning the full dock. Fixed in `91aa9d7e0` using DSH's shared geometry variables
(`--dsh-composer-side-clearance` and the composer card max width) on `.dsh-openspec-lifeline`,
with wide and 1080px captures re-recorded.

### Round 5 — one stale evidence frame (on `cc54b48a6`)

`integration-reviewer-admission-5` found that `reviews/ui/captures/reviewing-from-draft.png` and
GIF frame 8 still came from the pre-fix raw capture because the GIF rebuild script overwrote the
PNG from the old raw directory after the recapture. This was corrected by rebuilding both from
the final-tree raw capture: the new image shows the vertical gate steps, visible borders and the
Chat-column life-line width; `final-life-line.gif` was regenerated (13 frames, 1200x907, 19.8s,
1.64 MB). All other captures/GIF frames were already from the final tree; the reviewer confirmed
the three visual fixes, width alignment, generated/vendored bundle equality and current
spec-review PASS in code.

### Round 6 — PASS (on `f2c90697e`)

`integration-reviewer-admission-6` returned **PASS** on HEAD
`f2c90697e5c9f3a15cf77f6c06a9563e419a9333` (code `c379ba882`): all 135 conformance scenarios were
represented; corrected `reviewing-from-draft.png` and all 13 GIF frames match final PNGs
(1200x907, 19.8s); prior fixes (supported tokens, vertical steps, complete-PASS Archive copy, Chat
width, overlay/session isolation) were preserved; current spec-review PASS was confirmed through
built `lib`; 43 vendored plugin files were byte-equal; `git diff --check` passed and the working
tree was clean. It noted tasks 4.5/4.7 were still open at that point and found no code/evidence
blockers.

### Round 7 — Planning tab overflow on merged tree (on `fb52e77e5`)

`integration-reviewer-admission-7` returned **FINDINGS** on the merged tree: missing-artifact tab
labels appended `(Not written yet.)`, making `Tasks (Not written yet.)` overflow the panel segments
at 1456px and 1080px. Fixed in `61f349bb0`: tab labels stay short (`Why`, `Design`, `Specs (0)`,
`Tasks`), disabled options keep the `Not written yet.` title tooltip, and a visible note
(`Design, Specs (0), Tasks: Not written yet.`) explains missing artifacts; `panel.test.ts` updated
to assert the concise label, tooltip and visible explanation. `planning.png` and
`planning-1080.png` were re-recorded on the final code and the GIF Planning frame regenerated.
The reviewer also confirmed all 23 requirements/135 scenarios represented, guidance at
11233 ≤ 11264 bytes, 43 vendored files byte-equal, spec-review PASS via built `lib`, and unchanged
frame counts.

### Round 8 — PASS on final merged tree (on `ca10d1ffe`)

`integration-reviewer-admission-8` returned **PASS** on HEAD
`ca10d1ffeedd5e4ba27096f0775e594244c46449` (code `3af467c7c`): Planning is readable at 1456px and
1080px with no overflow, tooltip/visible explanation/pre-PASS locks preserved; all 23 requirements
and 135 scenarios represented; 17 captures and 13 GIF frames match final PNGs; guidance preserves
both sides of the merge at 11233 ≤ 11264 bytes; 932 generated files and 43 vendored OpenSpec files
checked; spec-review PASS confirmed via built code; fresh `origin/main` included; `git diff --check`
clean and working tree clean. It left tasks 4.5/4.7 to the delivery bookkeeping; no blockers.

### Final verification after fixes

- A fresh read-only lane-3 review (`lane3-reviewer-final-visual`) on `c379ba882` returned **PASS**
  for the final client delta, generated bundles and non-regression.
- Full gate on `c379ba882` passed: `DSH_SKIP_UPDATE=1 pnpm check` (`Test Files 290 passed | 1
  skipped (291)`, `Tests 3830 passed | 5 skipped (3835)`), `gen:check` 902 files,
  `validate:repo`, `validate:composition`, `dogfood`. The first attempt hit one unrelated flaky
  `ENOTEMPTY` cleanup error in `plugin-github-cli/test/index.test.ts`; that file passed alone (7/7)
  and the full gate rerun passed. Details are in `reviews/gate.md`.
- Live evidence was fully re-recorded from the final tree: 17 PNG captures under
  `reviews/ui/captures/` (wide 1456x1100, narrow 1080x919) and
  `reviews/ui/final-life-line.gif` (13 live frames, 1200x907, 19.8s, 1.64 MB). The
  `reviewing-from-draft.png` frame was regenerated after round 5 so every frame is final-tree
  evidence. All approved E
  states, cancel/return, unavailable/draft, Apply handoff and narrow layout are covered and compared
  in `reviews/ui/comparison.md`; tasks 4.3 and 4.6 are now ticked.
- Merging `origin/main` after round 6 changed the base and delivery guidance: full gate on merged
  tree `801cb00b9` passed (`Test Files 300 passed | 1 skipped (301)`, `Tests 3879 passed | 5
  skipped (3884)`, `gen:check` 932 files, `validate:repo` 2243 files, `validate:composition`,
  `dogfood`), and all 587 `plugin-openspec` tests passed. After the round-7 tab-label fix
  (`61f349bb0`/`3af467c7c`), the full gate passed again with the same totals and `planning-1080.png`
  was added (17 captures total), recorded in `reviews/gate.md`. Round 8 on `ca10d1ffe` returned
  **PASS**; task 4.5 is satisfied. PR [#106](https://github.com/sergey-akhalkov/dsh-studio/pull/106)
  was opened from `enforce-spec-review-admission` to `main` with the change/review links, gate
  results, attached final GIF and deferred findings; `gh pr view` reported `mergeable: MERGEABLE`
  (no merge conflicts; CI check pending at opening). No merge, auto-merge, sync or archive was
  performed.

## Final round 9 — official stages and separate PRs PASS at `2f0c7b264`

The fresh read-only integration reviewer checked the combined tree against both revised delta specs
and the owner's instruction: all **10 requirements / 49 scenarios** in `openspec-life-line` and
`openspec-delivery-flow` have `met` evidence; no proposal/design contradiction or regression of the
previous admission/panel contract was found. It confirmed the exact seven official labels, order,
locale/status keys and state transitions (Complete active before archive, Archive done only after
archive, stale/missing integration PASS returns Verify) and no old phase keys. It verified both PR
gates, change/review links, human merges, agent no-merge/no-auto-merge, the policy/runtime boundary
and this change's explicit in-flight PR #106 migration; guidance remains 11263/11264 bytes. The
working tree was clean, all 43 vendored OpenSpec files matched their package, `324c50553` was
formatter-only, and rc124 did not change client/guidance. It reviewed all 17 PNGs and all 14 GIF
frames (22.4 s), found no blocking visual defects or secrets, accepted the documented user-approved
nomenclature deviation from E, and found the gate record consistent and honest about the Biome fix
and rc.2 CLI shim.

One non-blocking wording inaccuracy was noted: `conformance.md` attributed the `1 / 3` live Apply
capture to the `LL` test, which actually asserts `4 / 12`. The row was corrected in the evidence
commit to state both values and their sources; the Apply-progress requirement was already covered.
**Verdict: PASS**. The reviewer did not rerun build/tests/live host; gate results were verified from
the recorded run, and the live fixtures have no model credential.

## PR update after final PASS

Branch `enforce-spec-review-admission` was pushed to `origin` at
`4337436e93263e8dbc4d4128b2a93d2c57720dcc`; fresh `origin/main` rc124
`4cabd98a2ac6a3b11fae3e40e6b69bf073842aab` is an ancestor (0 behind). PR
[#106](https://github.com/sergey-akhalkov/dsh-studio/pull/106) was updated in place with the revised
title/body, change/review/gate/UI links, the integration PASS, and the new 14-frame GIF attachment;
`gh pr view 106` reported **OPEN**, `mergeable: MERGEABLE` (CI release/versions pending at the
check). No merge, auto-merge, spec sync or archive was performed.

## Scope and limits

The completed reviews performed static source/diff and evidence checks; reviewers did not run
Vitest, installation, build or servers. The live audit ran in an isolated dev host with Microsoft
Edge, throwaway DSH homes under `%TEMP%` and a temporary audit workspace; the missing model
credential produced only the environment's `MISSING_CREDENTIAL` chat card while all OpenSpec Host
routes and UI states worked. A code, merge, base or comparison-evidence change invalidates an
integration review and requires a fresh one.
