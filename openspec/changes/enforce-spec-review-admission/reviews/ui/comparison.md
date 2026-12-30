# Approved Reference Comparison (Variant E)

- **Approved reference**: `openspec/changes/enforce-spec-review-admission/design/approved/`
  (`index.html`, state captures `explore.png`, `planning.png`, `reviewing.png`, `findings.png`,
  `ready.png`, `applying.png`, `complete.png`, `unavailable.png`, `draft.png`, `ready-1080.png`,
  `complete-1080.png`, `approval.md`).
- **Selected journey**: one chat-bottom OpenSpec life line in the existing
  `conversation.input.dock` above the composer/timeline, with plan content, findings and Apply in
  the existing OpenSpec panel; variant E is the approved direction. No new screen, route or slot was
  added.
- **Implementation paths**: `packages/plugin-openspec/src/client/index.tsx` (`OpenSpecLifeLine`,
  `ChangeView`, `ChangeBody`), `src/client/panel.ts` (phase/watch helpers),
  `src/host/index.ts` (`life=1` and change routes).

| Approved state / capture | Approved E content | Implementation and automated evidence | Live/GIF status |
| --- | --- | --- | --- |
| Explore — `explore.png` | Line visible before a change, Explore active, other phases future, status explains Explore and next capture step | `lifeState('explore')`, `lifeMarks` Explore active; `LL` “stays hidden in ordinary sessions and shows Explore before a change exists”; registered via `conversation.input.dock` in `CI` | Pending live capture in task 4.6 |
| Planning — `planning.png` | Explore done, Plan active; line shows planning status, no plan content | `lifeState('planning')`; `LL` “marks Explore done and Plan active when Propose starts directly” | Pending live capture in task 4.6 |
| Reviewing — `reviewing.png` | Review active, status says independent review is running, Cancel action | `lifeState('reviewing')`; `LL` review-state test asserts `life.reviewingStatus` and Cancel POST; summary/handoff stays closed | Pending live capture in task 4.6 |
| Findings — `findings.png` | Review warning/bad, findings status, View findings and Repair actions, plan closed | `lifeMarks('findings')`; `LL` review-state test asserts `life.findingsStatus`, `life.viewFindings` change address, `review.repair` draft; `PT` findings gate locked | Pending live capture in task 4.6 |
| Ready — `ready.png` / `ready-1080.png` | Current PASS opens plan tabs and enables Apply; Review done, Implementation active, status says ready and offers Open plan only | `PT` “opens readable tabs and Apply on current PASS”; `LL` “shows readiness after PASS before any task is done and progress once implementation starts” asserts `life.readyStatus`, Implementation active and Open plan address; `PT` invalidation unlock test | Pending live capture in task 4.6 |
| Applying — `applying.png` | Implementation active with completed/total task counts; status reports implementation progress and open tasks action | `LL` “shows Implementation progress after PASS and opens plan or tasks” asserts `4 / 12` and addresses; readiness/progress test asserts `1 / 12` and `life.applyingStatus`; `CI` Apply enabled only when current PASS and not complete (`PT` Apply tests) | Pending live capture in task 4.6 |
| Complete — `complete.png` / `complete-1080.png` | Done complete only with tasks checked and current integration PASS, or archived | `LL` “keeps Verification active until tasks are complete and integration PASS is current”; integration admission tests; archived state shows Done | Pending live capture in task 4.6 |
| Unavailable — `unavailable.png` | Review warning, review-not-completed status, draft discussion and retry actions, Apply closed | `LL` review-state test asserts `life.unavailableStatus`, `review.draft` and `review.retry` POSTs; `PT` unavailable gate shows draft action and locked Apply | Pending live capture in task 4.6 |
| Draft — `draft.png` | Draft discussion explicitly labelled, never a plan handoff; retry remains explicit | `lifeState('draft')`; `LL` draft status/actions and overlay-under-incomplete test; `RG` draft publication labels replies; `GT` draft tests; `PT` draft gate locked | Pending live capture in task 4.6 |
| Cancel / return controls | Cancel while reviewing; restart after cancellation; overlay stays until explicit retry | `LL` cancelled state and Cancel/Restart tests; `RA` transition table; `GT` cancelled persistence; `HI` review action route tests | Pending live capture in task 4.6 |

## Surface consistency notes

- Life line renders only phase labels, status/action copy and a uniform mark row; it never renders
  proposal, design, spec or task content (`LL` text assertions).
- Panel gate uses the existing panel header, Tag, Button and artifact tab controls; locked active
  changes hide artifact bodies and disable Apply, while archived changes remain readable without a
  review record (`PT` gate tests).
- Locale copy is registered through the existing plugin namespace (`EN` dictionary in
  `src/client/index.tsx`); tests use the translation-key harness and assert the review/life-line
  keys.
- Approved E was selected by the owner with «Да, вариант E» (record:
  `design/approved/approval.md`). The rejected top strip from variant C is not implemented.
- Live path, state captures and sanitized GIF are audited under task 4.6; until then this file
  records reference parity from code/tests, not a visual pass.

## Live inspection blocker (2026-12-30)

An isolated dev-host attempt used throwaway `DSH_HOME`/`DSH_DEV_HOME` directories under `%TEMP%`
and Microsoft Edge (the only permitted browser), first with the setup bundle and then with
`--plugin plugin-openspec`. The Host life-line route returned HTTP 200 with `specFlow: true`
for the test session in a temporary OpenSpec workspace, but the dev Web page did not mount the
OpenSpec client bundle (`document.body` contained no `.dsh-openspec-lifeline`; resource entries
showed no plugin client load) and no approved state could be captured. No screenshots or GIF from
the final tree were produced, the narrow life-line layout was not visually inspected, and visual
PASS is blocked. This is an environment/tooling blocker for the required live/GIF evidence, not a
claim that the automated state tests fail.
