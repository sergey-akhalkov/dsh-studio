# Lane 3 Review

- **Change**: `enforce-spec-review-admission`
- **Lane**: 3 — review surfaces (Host read model/routes, panel gate, life line, guidance)
- **Reviewers**: fresh read-only `subagent_codex` sessions `lane3-reviewer-admission` (initial),
  `lane3-reviewer-admission-2` (round 2), `lane3-reviewer-admission-3` (round 3),
  `lane3-reviewer-admission-4` (round 4), `lane3-reviewer-admission-5` (round 5),
  `lane3-reviewer-admission-6` (round 6) and `lane3-reviewer-admission-7` (final);
  plan/implementation author `lead`
- **Preferred reviewer**: Codex; **actual reviewer**: Codex; no fallback
- **Verdict**: PASS
- **Reviewed commits**: `0515920ef` (initial), `061e7cdcd`, `fdd590b5b`, `68bbeec1a`,
  `b610cacc4`, `52d53661a`, `ee8bfda4c` (final; generated outputs refreshed alongside each source fix)
- **Scope**: `packages/plugin-openspec/src/host/change-list.ts`, `change-detail.ts`,
  `review-admission.ts`, `review-gate.ts`, `index.ts`, `workspace-reads.ts`, `rulebook.ts`,
  `src/client/panel.ts`, `src/client/index.tsx`, `assets/guidance/explore-context.md`,
  `assets/guidance/delivery-guidance.md`, `packages/plugin-openspec/package.json`, and the lane-3
  test files `change-list.test.ts`, `change-detail.test.ts`, `panel.test.ts`, `life-line.test.ts`,
  `skill-provider.test.ts`, `rulebook.test.ts`, `budget.test.ts`, `explore-guidance.test.ts`,
  `review-gate.test.ts`; delta specs for panel, life line, delivery flow and Explore; design
  D7–D8; approved reference `design/approved/`.

## Findings and closure

Initial review on `0515920ef` found seven issues:

1. Retry in the life line did not start the workflow through the conversation input; fixed by
   moving prompt submission into the handoff and verifying `retry-review` POST + input handoff.
2. `routeRead(..., bypassCache=true)` lost fresh/observe/invalidation semantics with the review gate
   attached; fixed with the shared stable-read path and route coverage.
3. Integration admission ignored untracked implementation inputs; fixed to reject tracked-diff
   misses via `git ls-files --others --exclude-standard` and cover stale/recovered cases.
4. An open panel did not react to canonical/overlay/commit-only admission changes; fixed with review
   watch paths, admission invalidation and mounted refresh coverage.
5. A life-line snapshot could leak across sessions; fixed with session-keyed state and lifecycle
   guards, covered by session-switch tests.
6. Archived life-line opens used the active change address; fixed by deriving the actual
   `archive/*-<change>` name and testing the archived address.
7. A current PASS detail did not show the gate PASS state; fixed to always render the active-change
   gate with PASS copy/tone and updated coverage.

Round 2 found four follow-ups: a React hook-order violation from conditional `useInput`; retry could
overwrite a draft typed while the POST was pending; panel retry did not start the workflow; and a
repeated invalidation could label an old read with a newer workspace version. Fixed by making the
life line hook-free of composer hooks, reading live composer state at write time with append
protection, wiring panel retry to the same handoff, and introducing bounded `readStable`.

Round 3 found two follow-ups: the `life=1` route bypassed stable reading and could publish a stale
PASS; and out-of-order GET replies (poll vs post-action refresh) could overwrite the current
overlay. Fixed by wrapping the whole life snapshot in `readStable` and adding a per-component
request sequence with lifecycle cleanup; regression tests cover repeated invalidations and delayed
old replies.

Round 4 found one lifecycle follow-up: a late retry POST after unmount or session A → B → A could
still start a request/publication in the life line. Fixed with a captured lifecycle generation and
unmount/session-switch regression tests.

Round 5 found two follow-ups: the same late-POST lifecycle gap in panel `ChangeBody`, and `lifeState`
returning `planning` before honoring a live session overlay when canonical admission became
`incomplete`. Fixed with a `ChangeBody` lifecycle guard and reordered precedence (canonical PASS →
session overlay → canonical non-PASS), with delayed-POST and overlay-under-incomplete tests.

Round 6 found one approved-E follow-up: PASS with 0/N tasks was shown as applying progress instead
of the approved `ready` state. Fixed by splitting `ready` (open plan, readiness copy) from
`implementation` (progress counts), keeping Implementation active and adding the regression test.

Final review on `ee8bfda4c`: PASS. Delivery guidance measured 11254 ≤ 11264 bytes; typecheck
`tsconfig.check.json` and `git diff --check` passed in the reviewer's read-only environment; no
blocking regressions or weakened tests were found.

The reviewer did not run Vitest, installation, build or servers, and did not verify live UI/GIF or
the final rendered visuals; those remain in tasks 4.4–4.6 and the integration review.

## Post-lane delta review

After the lane-3 PASS, integration review changes touched delivery guidance (portable record field
format while staying at 11259 ≤ 11264 bytes), the change's `reviews/spec-review.md` record format
and review/conformance evidence. A fresh read-only reviewer `lane3-reviewer-final-admission`
checked final HEAD `61f739ae1` and returned PASS: guidance preserves full-plan, independent
review, fallback, unavailable/draft, GIF and PR rules; `parseSpecReviewRecord` accepts the shipped
record with single bare SHA `5ca028c6c6ebd08adb783af8853f7b1afcd331e0` and `readCanonicalAdmission`
returns `pass`; approved E `ready`/`applying`, overlay precedence, lifecycle/sequence/readStable,
panel/Apply lock, archived reads and life-line states remain intact; conformance/UI docs honestly
record the live/GIF blocker and do not claim visual PASS. The reviewer did not run Vitest, build,
servers or live UI/GIF; visual/integration acceptance remains separate.

## Post-live delta review

The live audit found two client integration defects after the previous lane-3 PASS: list slot
`conversation.input.dock` must register with `id` rather than `key`, and the life line must render
`PANEL_CSS` itself because it can appear without the panel. Fixed in
`914a2f11fae738ab915a7d53d1388ebdef65d6c0`; generated outputs refreshed in
`cc451d829373b1a82eb214ff9e33cd9d83b69ee8`. A fresh read-only reviewer
`lane3-reviewer-post-visual` checked the delta against tasks 3.1–3.4, D7–D8, the delta specs and
approved E and returned **PASS**: dock registration uses `id: OPENSPEC_ID, order: 30`; sidebar and
plugin-config registrations are unchanged; tests assert id/order/locale and the life-line style
without weakening prior checks; the repeated `PANEL_CSS` is identical to the panel copy with no new
conflicting selectors; states/copy/actions and handlers remain intact; both generated client
bundles match and contain the fixes. The reviewer did not run Vitest, build or live UI; visual/
integration acceptance remains separate and is recorded in `reviews/ui/comparison.md`.

## Final visual-fix lane review

Integration review and the owner's width requirement then produced three more client fixes:
supported DSH tokens for visible borders and warning/error/success distinction, a vertical
non-overlapping panel gate step list, a `review.completeCopy` for complete PASS changes whose
action is Archive, and a Chat/composer-column width on the life line using
`--dsh-composer-side-clearance`/`--dsh-composer-card-max-width`. Fixed in
`5e1b3be5c0dd4c0430fdabbb5529bafb34b99b0a` and
`91aa9d7e0cdb49a1d9f1ec755c5037d367c38a0b`; outputs refreshed in
`c379ba882dfe7c0de4bc107e76d13b2b033701ea`. A fresh read-only reviewer
`lane3-reviewer-final-visual` checked the delta against tasks 3.1–3.4, D7–D8, delta specs,
approved E and lane-3 records and returned **PASS**: unsupported tokens are gone and replacements
match installed DSH primitives; gate steps are vertical with marker spacing; complete PASS uses
Archive copy while incomplete PASS keeps Apply copy; life-line width matches
ConversationRoot/InputBar geometry with wrapping intact; both generated client copies contain the
fixes; no behavior/action regressions found; `git diff --check` passed. The reviewer did not run
Vitest, build or servers; live captures, gate and integration re-review remain separate.

## Final Planning tab-label lane review

Integration review found missing-artifact tab labels with `(Not written yet.)` overflowed the panel
segments in Planning. Fixed in `61f349bb0` (outputs `3af467c7c` on top of merged `origin/main`):
short tab labels, preserved `Not written yet.` tooltips on disabled missing artifacts, and a
visible separate missing-artifact note; `test/panel.test.ts` updated without weakening locking or
selection refusal. A fresh read-only `lane3-reviewer-tab-label` checked the delta against tasks
3.1–3.4, D7–D8, delta specs and approved E and returned **PASS**: labels readable with no overflow
at 1456px/1080px captures, explanation and pre-PASS lock preserved, only expected files changed,
both generated client copies match, `git diff --check` clean, no regressions found. The reviewer
did not run Vitest/build/servers; full gate and final integration review remain separate.
