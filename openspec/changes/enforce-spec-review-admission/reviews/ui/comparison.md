# Approved Reference Comparison (Variant E, official stages)

- **Approved reference**: `openspec/changes/enforce-spec-review-admission/design/approved/`
  (`index.html`, original E state captures and `approval.md`). The original A–E journey selection
  remains the layout/interaction approval. The owner then explicitly replaced the six invented phase
  labels with the seven official OpenSpec stages and chose separate plan and implementation PRs;
  the approval addendum records both instructions verbatim.
- **Selected journey**: one chat-bottom OpenSpec life line in the existing
  `conversation.input.dock` above the composer/timeline, with plan content, findings and Apply in
  the existing OpenSpec panel. The line now shows **Explore → Propose → Review → Apply → Verify →
  Complete → Archive**; no new screen, route or slot was added.
- **Implementation paths**: `packages/plugin-openspec/src/client/index.tsx` (`OpenSpecLifeLine`,
  `lifeState`, `lifeMarks`, `LIFE_PHASES`), `src/client/panel.ts`, `src/host/index.ts` (`life=1`
  and review routes), `src/host/rulebook.ts` and `assets/guidance/delivery-guidance.md`.
- **Final audited tree**: source `81e0f36cca81adb36b0dd9b0c46bee974e02b4bf` plus guidance fixes
  `4e95f6195ca92968f5e511f42505ca1ecffef86c` and
  `2a0d2ccd8eb248993243b039f390349f9d153b13`; generated outputs
  `aaa73df06ec148ba74f588270674e5b6cd463cef`. Fresh `origin/main` rc123 (`eb78eab4d`) was
  merged at `dd975d50d` before the captures; fresh `origin/main` rc124 (`4cabd98a2`) was merged at
  `87e19df5e6c3d0120f4e3f212faf0f82ad26fb40` after the captures. Main's only OpenSpec source
  change is formatting in `src/host/index.ts` plus package version/dependency updates, with no
  client/guidance change, so the captures remain final-tree visual evidence and the final gate and
  integration review cover `87e19df5e` plus evidence docs.
- **Evidence**: sanitized live captures in `reviews/ui/captures/` (17 PNGs) and the 14-frame GIF
  `reviews/ui/final-life-line.gif` (1200×910, 22.4 s, 1.2 MB). Browser chrome and tokens are not in
  the captures.

| State / capture | Official-stage content | Implementation and automated evidence | Live result |
| --- | --- | --- | --- |
| Explore — [explore.png](captures/explore.png) | Explore active, remaining six phases future; no change created | `LL` Explore state, seven-label locale and marks; `PT` locale test | PASS — Explore active with "Clarifying the task and boundaries; no change is created yet." |
| Propose — [planning.png](captures/planning.png), [planning-1080.png](captures/planning-1080.png) | Explore done, Propose active; plan assembly status; locked panel | `LL` direct-Propose test; `PT` missing-artifact tabs/tooltip/note | PASS — `add-auth` shows Propose active, seven labels and the locked panel; 1080px capture wraps the seven phases and shows the readable tabs/note. |
| Pending — [pending.png](captures/pending.png) | Propose complete, Review active/pending; Retry review | `LL` pending status/action; `RA` canonical pending; `PT` locked gate | PASS — `add-payment` with no review record shows "Review is pending; the plan stays closed." and Retry review. |
| Reviewing — [reviewing.png](captures/reviewing.png) | Review active/running; Cancel review | `LL` reviewing status and Cancel POST | PASS — Retry review started the review prompt and moved the line to "Review running; the independent reviewer is checking the plan." with Cancel review. |
| Cancelled — [cancelled.png](captures/cancelled.png) | Review warning/cancelled; Restart review | `LL` cancelled status/action; `RA`/`GT` persistence | PASS — Cancel review produced "Review cancelled; restart it when ready." with Restart review. |
| Unavailable — [unavailable.png](captures/unavailable.png) | Review not completed; Discuss draft and Retry review; Apply closed | `LL` unavailable status/actions; `RG`/`GT` unavailable persistence | PASS — persisted `unavailable` overlay restored after Host restart: "Review is not completed; discuss the draft or retry." with Discuss draft and Retry review. |
| Draft — [draft.png](captures/draft.png) | Explicit draft discussion, never approval/handoff; Retry review | `LL` draft status/actions; `RG` draft publication; `PT` draft gate | PASS — Discuss draft shows "Draft discussion is active; this is not an approval or handoff." and keeps Retry review. |
| Reviewing from draft — [reviewing-from-draft.png](captures/reviewing-from-draft.png) | Retry from draft returns to Review running | `LL` retry workflow and overlay precedence | PASS — Retry review from Draft returned to Review running with Cancel review. |
| Findings — [findings.png](captures/findings.png) | Review bad/warning, FINDINGS; View findings and Repair | `LL` findings status/actions; `PT` locked findings gate | PASS — `add-search` shows FINDINGS and "The reviewer returned findings; the plan stays closed." with View findings and Repair and re-review. |
| Ready — [ready.png](captures/ready.png), [ready-1080.png](captures/ready-1080.png) | Review done, Apply active; PASS enables plan and Apply | `LL` readiness test (Apply active, `life.readyStatus`); `PT` unlock test | PASS — `add-audit` shows PASS, Apply active, "Review PASS received; Apply can start.", Open plan, and the panel with readable tabs and enabled Apply change; 1080px capture shows the same. |
| Apply — [applying.png](captures/applying.png) | Apply active with task progress; Open plan and Open tasks | `LL` Apply progress test (`1 / 3`); `PT` Apply-enabled test | PASS — `add-export` after checking one task: "Apply in progress. 1 / 3" with Open plan and Open tasks. |
| Verify — [verification.png](captures/verification.png) | Apply done, Verify active; integration evidence missing | `LL` verification test; `IA` integration admission currentness | PASS — all 3 tasks checked with no integration PASS: "All tasks are checked; Verify needs a current integration PASS." Complete/Archive remain future. |
| Complete — [complete.png](captures/complete.png), [complete-1080.png](captures/complete-1080.png) | Tasks and current integration PASS; Verify done, Complete active, Archive available but future | `LL` complete/archive tests; `IA`; `PT` complete copy/Archive | PASS — `add-export`/`add-sync` show "Complete; all tasks and checks are complete. Archive is available.", badge Complete, panel PASS copy and Archive action (Apply disabled); 1080px capture matches. |
| Archive — [archive.png](captures/archive.png) | All seven phases done including Archive; read-only change | `LL` archived status/marks; `AR` archive route tests; `PT` archived readability | PASS — clicking Archive moved `add-export` to `2026-12-30-add-export`; line shows all seven phases done, badge Archive, "Archive complete; the change is read-only.", and the panel detail read-only with archived tag. |
| Narrow layout | 1080px window: seven phases wrap; life line matches composer width; panel tabs/notes readable | `PT` narrow tests; `CI` wrap/width; `LL` phase rendering | PASS — [ready-1080.png](captures/ready-1080.png), [complete-1080.png](captures/complete-1080.png), [planning-1080.png](captures/planning-1080.png) (1080×919) show no clipping or horizontal scroll. |

## Final live/GIF audit

The live audit ran on the final tree in an isolated dev host
(`DSH_SKIP_UPDATE=1 node scripts/dev.ts --plugin plugin-openspec`) with throwaway `DSH_HOME` and
`DSH_DEV_HOME` directories under `%TEMP%`, a temporary Git workspace with fixture changes
`add-auth`, `add-payment`, `add-export`, `add-search`, `add-audit`, `add-sync` and `add-import`,
and Microsoft Edge (the only permitted browser). The Host used DSH `0.4.0-rc.2`.

All new visible states were exercised live through real Host routes and controls: Explore,
Propose, pending, retry → reviewing, cancel → cancelled, persisted unavailable after restart,
discuss draft, retry from draft, findings, ready, apply progress, verify, complete, and Archive.
The panel gate was exercised for planning, ready, complete and archived. The temporary model
credential is absent, so model turns end in the environment's `MISSING_CREDENTIAL` card; the Host
bound each session and ran every OpenSpec state/action independently of that missing credential.
No token or credential value is visible in the captures; browser chrome was cropped.

The 14-frame [final-life-line.gif](final-life-line.gif) was assembled from live final-tree frames:
Explore → Propose → Pending → Reviewing → Cancelled → Unavailable → Draft → Reviewing from Draft →
Findings → Ready → Apply → Verify → Complete → Archive. The 17 PNG captures under `captures/`
preserve the wide (1442×1093) and narrow (1080×919) states.

## Surface consistency notes

- The life line shows exactly the seven official stage names in order, with active/done/warning/bad/
  future marks; it never renders plan content. Complete is active before archive and Archive is
  done only after archiving; stale/missing integration evidence returns the line to Verify.
- Panel gate uses the existing panel header, Tag, Button and artifact tabs; locked active changes
  hide artifact bodies and disable Apply, while archived changes remain readable without a review
  record.
- Locale copy is registered through the existing plugin namespace (`EN` dictionary in
  `src/client/index.tsx`); tests assert the exact seven labels, complete/archived copy and absence
  of old phase keys.
- The original approved E layout and interactions remain; the seven official labels, status copy,
  Complete/Archive state split and the two-PR process are the user-approved nomenclature/process
  deviation recorded in `design.md`, `design/approved/approval.md` and the delta specs.
- The live audit found no remaining visible defects or approved-state gaps. The missing model
  credential card is an audit-environment condition, not an OpenSpec UI state.
