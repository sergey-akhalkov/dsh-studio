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
- **Final audited tree**: source commits `5e1b3be5c0dd4c0430fdabbb5529bafb34b99b0a` (visual states/copy),
  `91aa9d7e0cdb49a1d9f1ec755c5037d367c38a0b` (Chat-column width) and
  `61f349bb07eb9369cbdf7362d9655ea6a7171e85` (readable missing-artifact tabs), generated outputs
  `3af467c7c6b1a3fa457042009ae95ef0e2349317` on top of merged `origin/main` (`801cb00b9`). Full gate
  results: `reviews/gate.md`.
- **Merge note**: `origin/main` was merged at `801cb00b9`; client code is identical to `c379ba882`
  except the missing-artifact tab-label fix `61f349bb0`. Planning captures (`planning.png`,
  `planning-1080.png`) were re-recorded after that fix; all other captures remain final-tree
  evidence because only missing-artifact tab labels changed (only `add-auth` has missing artifacts).
- **Evidence**: sanitized live captures in `reviews/ui/captures/` and the animated final-tree GIF
  `reviews/ui/final-life-line.gif`.

| Approved state / capture | Approved E content | Implementation and automated evidence | Live result and capture |
| --- | --- | --- | --- |
| Explore — `explore.png` | Line visible before a change, Explore active, other phases future, status explains Explore and next capture step | `lifeState('explore')`, `lifeMarks` Explore active; `LL` “stays hidden in ordinary sessions and shows Explore before a change exists”; registered via `conversation.input.dock` in `CI` | PASS — [captures/explore.png](captures/explore.png): Explore active, other phases future, status “Clarifying the task and boundaries; no change is created yet.”; dock mounted in the chat above the composer, with the same column width as the composer and a visible border/background. |
| Planning — `planning.png` | Explore done, Plan active; line shows planning status, no plan content | `lifeState('planning')`; `LL` “marks Explore done and Plan active when Propose starts directly” | PASS — [captures/planning.png](captures/planning.png) and [captures/planning-1080.png](captures/planning-1080.png): `add-auth` incomplete plan shows Explore done, Plan active, planning status; no plan content in the line; panel add-auth locked, with readable `Why`, `Design`, `Specs (0)`, `Tasks` tabs and visible `Design, Specs (0), Tasks: Not written yet.` note (also at 1080px). |
| Reviewing — `reviewing.png` | Review active, status says independent review is running, Cancel action | `lifeState('reviewing')`; `LL` review-state test asserts `life.reviewingStatus` and Cancel POST; summary/handoff stays closed | PASS — [captures/reviewing.png](captures/reviewing.png): clicked Retry review in live UI; Review active, “The independent reviewer is checking the plan.”, Cancel review shown; panel gate `Review running` with Apply change disabled. |
| Findings — `findings.png` | Review warning/bad, findings status, View findings and Repair actions, plan closed | `lifeMarks('findings')`; `LL` review-state test asserts `life.findingsStatus`, `life.viewFindings` change address, `review.repair` draft; `PT` findings gate locked | PASS — [captures/findings.png](captures/findings.png): FINDINGS badge and Review warning mark use the supported error color, View findings and Repair and re-review actions; clicking View findings opened the locked panel with blocking findings, a visible gate border, vertical step list and disabled Apply. |
| Ready — `ready.png` / `ready-1080.png` | Current PASS opens plan tabs and enables Apply; Review done, Implementation active, status says ready and offers Open plan only | `PT` “opens readable tabs and Apply on current PASS”; `LL` “shows readiness after PASS before any task is done and progress once implementation starts” asserts `life.readyStatus`, Implementation active and Open plan address; `PT` invalidation unlock test | PASS — [captures/ready.png](captures/ready.png): PASS badge, Explore/Plan/Review done, Implementation active, `PASS received; implementation can start.`, Open plan; panel tabs unlocked, proposal readable and `Apply change` enabled. Live click of Apply filled composer with `/openspec-apply-change add-export` without submitting: [captures/ready-apply-draft-1080.png](captures/ready-apply-draft-1080.png). |
| Applying — `applying.png` | Implementation active with completed/total task counts; status reports implementation progress and open tasks action | `LL` “shows Implementation progress after PASS and opens plan or tasks” asserts `4 / 12` and addresses; readiness/progress test asserts `1 / 12` and `life.applyingStatus`; `CI` Apply enabled only when current PASS and not complete (`PT` Apply tests) | PASS — [captures/applying.png](captures/applying.png): Implementation active, `Implementation in progress. 1 / 3`, Open plan and Open tasks actions; panel tasks view shows progress 1/3 with checked/unchecked rows and Apply change enabled. |
| Verification — (life-line progression) | Verification active when all tasks are checked but integration PASS is not current | `LL` “keeps Verification active until tasks are complete and integration PASS is current”; `LL` integration admission tests | PASS — [captures/verification.png](captures/verification.png): all tasks 3/3 checked, no current integration record, Verification active, Done future, status “All tasks are checked; verification needs a current integration PASS.” |
| Complete — `complete.png` / `complete-1080.png` | Done complete only with tasks checked and current integration PASS, or archived | `LL` “keeps Verification active until tasks are complete and integration PASS is current”; integration admission tests; archived state shows Done | PASS — [captures/complete.png](captures/complete.png): current integration PASS and 3/3 tasks show all phases done including Done, `Done; all tasks and checks are complete.`; panel shows PASS, 3/3 tasks, Archive offered and no Apply action, with copy “Current independent spec review PASS; all tasks are complete, so Archive is available.” |
| Unavailable — `unavailable.png` | Review warning, review-not-completed status, draft discussion and retry actions, Apply closed | `LL` review-state test asserts `life.unavailableStatus`, `review.draft` and `review.retry` POSTs; `PT` unavailable gate shows draft action and locked Apply | PASS — [captures/unavailable.png](captures/unavailable.png): persisted `unavailable` overlay restored after Host restart; Review not completed badge and Review warning use the supported warning color, visible border, Discuss draft and Retry review actions; panel shows draft discussion/retry and Apply change disabled. |
| Draft — `draft.png` | Draft discussion explicitly labelled, never a plan handoff; retry remains explicit | `lifeState('draft')`; `LL` draft status/actions and overlay-under-incomplete test; `RG` draft publication labels replies; `GT` draft tests; `PT` draft gate locked | PASS — [captures/draft.png](captures/draft.png): clicked Discuss draft; status “Draft discussion is active; this is not an approval or handoff.”, badge Review not completed, explicit Retry review; panel gate Draft discussion with Apply change disabled. |
| Cancel / return controls | Cancel while reviewing; restart after cancellation; overlay stays until explicit retry | `LL` cancelled state and Cancel/Restart tests; `RA` transition table; `GT` cancelled persistence; `HI` review action route tests | PASS — clicked Cancel review -> [captures/cancelled.png](captures/cancelled.png) (Review cancelled, Restart review, panel Review cancelled); clicked Restart review -> live UI returned to Review running with Cancel review; from Draft, Retry review returned to [captures/reviewing-from-draft.png](captures/reviewing-from-draft.png) with Review running. |
| Pending (additional honest state) | — | `RA` canonical pending; `LL` pending action/status tests; `PT` locked gate | PASS — [captures/pending.png](captures/pending.png): pending change with no record shows Review pending, Review active, Retry review; panel gate Review pending and disabled Apply. |
| Narrow layout — `ready-1080.png`, `complete-1080.png`, `planning-1080.png` | Life line and panel remain legible at 1080px with facts and actions wrapped rather than clipped | `PT` narrow card tests; `CI` responsive flex/wrap life-line layout; `LL` phase/action rendering | PASS — [captures/ready-1080.png](captures/ready-1080.png), [captures/complete-1080.png](captures/complete-1080.png) and [captures/planning-1080.png](captures/planning-1080.png): 1080px-wide window; the life line keeps the composer/chat column width instead of spanning the dock, phases wrap to a second line, status and action remain visible; panel detail, tabs and task facts remain readable without horizontal scrolling. |

## Final live/GIF audit

The live audit ran on the final tree in an isolated dev host using throwaway `DSH_HOME` and
`DSH_DEV_HOME` directories under `%TEMP%`, a temporary Git OpenSpec workspace with fixture changes
`add-auth`, `add-payment`, `add-export`, `add-search`, `add-audit`, `add-sync`, and `add-import`,
and Microsoft Edge (the only permitted browser). The Host was started with
`DSH_SKIP_UPDATE=1 node scripts/dev.ts --plugin plugin-openspec`; the OpenSpec panel and life line
were exercised through their real HTTP routes and live UI controls.

All states in the table above were exercised live: Explore from `/openspec-explore`, planning from
an incomplete change, pending/retry, reviewing, findings, ready, applying, verification, complete,
unavailable, draft, cancelled, cancel -> restart, draft -> retry, View findings, and Apply. The
two-session/lifecycle and archive paths remain covered by the automated gate; this live run
focused on the approved E visible journey and interactions. The model credential is absent in the
throwaway home, so model turns end in the UI's `MISSING_CREDENTIAL` card; the Host bound the
session before that failure, so every life-line/panel state and action worked from real session
and workspace data. No token or credential value is shown in the captures; the browser chrome was
cropped out and the throwaway workspace is identified only by the neutral `audit-workspace` name.

The live audit and integration review found the following visible integration defects; all were
fixed before the final captures and GIF were recorded:

- `conversation.input.dock` is a list slot: registering it with `key` (instead of `id`) made the
  slots runtime reject the registration and the life line never mounted. Fixed in `914a2f11f`:
  `id: OPENSPEC_ID, order: 30` (with optional `key`/`id`/`order` in `SlotOptions`), tests updated in
  `LL` and `PT`.
- The life line's CSS lives in `PANEL_CSS`, which was previously rendered only by panel components,
  so the chat-dock line rendered unstyled when no panel was open. Fixed in `914a2f11f`:
  `OpenSpecLifeLine` renders `<style>{PANEL_CSS}</style>`; `LL` asserts the mounted style includes
  `.dsh-openspec-lifeline`.
- The first life-line styles referenced unsupported `--dsw-alias-*` tokens, so borders/backgrounds
  and warning/error/success distinctions were missing. Fixed in `5e1b3be5c`: supported DSH tokens
  (`border-l2`, `radius-md`/`sm`, `bg-layer-1`, `bg-module-platform`, `state-warn-primary`,
  `state-error-primary`, `state-success-primary`, `state-business-primary`,
  `button-primary-fill`/`hover`, `label-primary-foreground`) now style the container, status badge,
  marks and primary action.
- The panel gate's three-step list was a wrapping flex row with outer markers overlapping the
  labels. Fixed in `5e1b3be5c`: the list is a vertical `flex-direction: column` with a 4px gap;
  captures show clean `1. Full plan`, `2. Independent review`, `3. Plan and Apply`.
- A complete change with current PASS still showed “Apply is enabled” while Archive replaced
  Apply. Fixed in `5e1b3be5c` with `review.completeCopy` (“Current independent spec review PASS;
  all tasks are complete, so Archive is available.”) and a `PT` regression test.
- Per owner request, the life line now matches the Chat/composer column width instead of spanning
  the full dock. Fixed in `91aa9d7e0` using DSH's shared geometry variables
  (`--dsh-composer-side-clearance`, `--dsh-composer-card-max-width`) on `.dsh-openspec-lifeline`;
  wide and 1080px captures show aligned widths and intact wrapping.
- In Planning, appending `(Not written yet.)` to unavailable tab labels overflowed the panel
  segments. Fixed in `61f349bb0`: tab labels stay short (`Why`, `Design`, `Specs (0)`, `Tasks`),
  the `Not written yet.` tooltip remains on disabled options, and a separate visible note
  (`Design, Specs (0), Tasks: Not written yet.`) explains missing artifacts for the selected/locked
  view; captured in `planning.png` and `planning-1080.png`.

The sanitized final-tree GIF [final-life-line.gif](final-life-line.gif) was assembled from live
captured frames of the final tree (13 frames, 1200x907, 19.8 seconds; no browser chrome, tokens or
credentials). It walks Explore -> Planning -> Pending -> Reviewing -> Cancelled -> Unavailable ->
Draft -> Reviewing-from-Draft -> Findings -> Ready -> Applying -> Verification -> Complete. The
17 individual PNG captures above preserve the same live states at full app-viewport resolution
(wide 1456x1100, narrow 1080x919).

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
- The live audit found no remaining approved-state visual gaps after the fixes above; the
  missing model credential card is an audit-environment condition, not an OpenSpec UI state.
