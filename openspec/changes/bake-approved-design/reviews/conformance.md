# Conformance Matrix

- **Change**: `bake-approved-design`
- **Implementation commit**: `92e6530fe` (initial `092216eaa`; lane repair `30c4012a3`; generated
  outputs `03b27d957`; integration repair `92e6530fe`)
- **Spec-review PASS**: `cf097be8ddf14ebbe8975a4431f1d5410c652c1c` (`reviews/spec-review.md`)
- **Lane 1 PASS**: `30c4012a3` and repair re-review `92e6530fe` (`reviews/lane-1.md`)
- **Result**: all delta requirements, scenarios, proposal changes, goals and design decisions are
  `met`; no gap found before the full gate.

## Delta requirements and scenarios

| Delta requirement / scenario | Result | Evidence |
| --- | --- | --- |
| `openspec-delivery-flow` — Tracked approved prototype reference | met | `delivery-guidance.md:37-41` requires copying the approved original, local assets and state captures into tracked `design/approved/` (`index.html`), linking it in `design.md` with states/flows, revision and approval; `skill-provider.test.ts:550-582` asserts those clauses. |
| Approved prototype baked into the change | met | `delivery-guidance.md:37-41`; assertions at `skill-provider.test.ts:552-559` cover path, index, assets, metadata, scratch/ignored insufficiency and user-approved deviation. |
| Spec review verifies the reference | met | `delivery-guidance.md:58-64` requires verifying approved prototype references exist, are self-contained and match approval; assertion at `skill-provider.test.ts:560-562`; spec review recorded in `reviews/spec-review.md`. |
| `openspec-delivery-flow` — Approved reference validity | met | `delivery-guidance.md:71-73` separates material plan edits from any reference/states/flows/UX change; renews user approval and spec review unconditionally; rulebook Apply note `rulebook.ts:103` matches; assertions at `skill-provider.test.ts:572-579`. |
| Reference or approved UX changes | met | Same clauses: `delivery-guidance.md:40-41,71-73`; tests at `skill-provider.test.ts:558-559,572-579`; `rulebook.test.ts:77-79`. |
| `openspec-delivery-flow` — Final rendered comparison with the approved prototype | met | `delivery-guidance.md:117-133` maps approved states/flows to code/test evidence, captures final rendered/interaction evidence under `reviews/ui/` with commit/viewport/theme/scenario, and requires the independent reviewer to compare it with the reference; assertions at `skill-provider.test.ts:563-569`. |
| Final visual comparison passes | met | `delivery-guidance.md:128-131`; assertion at `skill-provider.test.ts:565-569`; conformance and integration review tasks at `tasks.md:2.2,2.4`. |
| `openspec-delivery-flow` — Visual comparison gate | met | `delivery-guidance.md:119-121,128-132` blocks PASS on missing evidence, unavailable visual inspection or unexplained differences unless a user-approved deviation is recorded in `design.md` and covered by current spec review; assertion at `skill-provider.test.ts:566-569`. |
| Missing or mismatched visual evidence | met | Same clauses; `rulebook.ts:82,97` reflects final comparison obligation for Propose/Apply; `rulebook.test.ts:58-75`. |
| `openspec-delivery-flow` — Durable review records and currentness (modified) | met | `delivery-guidance.md:100-110` keeps records under `reviews/`, names reviewer/session/commit/verdict/findings/closure, preserves PASS for checkbox/review-record/GIF-delivery bookkeeping and consistent supplementary evidence, and invalidates PASS for reviewed code/requirements/design/tasks/tests or comparison evidence and newly added contradictory evidence; assertions at `skill-provider.test.ts:570-583`. |
| Record contents / Record current / Record stale / Progress and evidence stay current | met | `delivery-guidance.md:100-110`; `reviews/spec-review.md` and `reviews/lane-1.md` are committed records; `skill-provider.test.ts:574-583` protects the bookkeeping and evidence distinction. |
| Comparison evidence changes | met | `delivery-guidance.md:104-106,131-132`; assertions at `skill-provider.test.ts:580-583`; design D2 `design.md:66-69`. |
| `openspec-delivery-flow` — Spec review precedes the human handoff (modified) | met | `delivery-guidance.md:71-78` preserves spec-review PASS gate and explicit reference edits; delta `specs/openspec-delivery-flow/spec.md:107-157` carries the modified requirement; `reviews/spec-review.md` records PASS before implementation. |
| Plan reaches the user only after PASS | met | `reviews/spec-review.md`; `delivery-guidance.md:71-78`; planning artifacts committed before implementation (`de75145bd`, `423daa7d8`, `cf097be8d`). |
| Plan edit after PASS | met | `delivery-guidance.md:71-73` names proposal, design, delta specs, tasks and approved reference; assertions at `skill-provider.test.ts:576-579`. |
| Checkbox-only progress does not stale the plan | met | `delivery-guidance.md:73-76` restricts the exception to checkbox/review-record/GIF-delivery bookkeeping, consistent supplementary evidence leaving inputs unchanged, and reopens on contradictory added/changed evidence; assertions at `skill-provider.test.ts:570-583`. |
| Spec-less change | met | `delivery-guidance.md:57-58` retains `skip_specs: true` complete-plan review. |
| Review criteria | met | `delivery-guidance.md:58-64` lists all criteria including prototype reference presence/self-containment/approval match. |
| No runtime reproduction required | met | `delivery-guidance.md:62-64` preserves contract inspection without runtime reproduction of not-yet-built behavior. |
| `openspec-explore` — Approved design handoff to the change | met | `explore-context.md:16` reports selected path/states/user decision to Propose/Update, keeps scratch files under `.tmp/answers/`, and forbids OpenSpec/project writes; assertions at `explore-guidance.test.ts:168-175`. |
| Approved prototype handoff | met | `explore-context.md:16`; `rulebook.ts:72`; `rulebook.test.ts:45-48`; `explore-guidance.test.ts:169-173`. |
| Scratch prototype remains scratch | met | `explore-context.md:16` keeps scratch under `.tmp/answers/`; Explore writes no OpenSpec artifact; assertion at `explore-guidance.test.ts:171-175`. |
| `openspec-skills` — Approved design obligations in the rulebook | met | `rulebook.ts:72,82,97,103`; `rulebook.test.ts:45-48,58-79`; Explore guidance displayed verbatim by rulebook (`rulebook.ts:58-65`). |
| Propose rulebook names the tracked reference | met | `rulebook.ts:82` requires recording the tracked approved prototype reference before spec review; assertions at `rulebook.test.ts:58-65`. |
| Apply rulebook names the final comparison | met | `rulebook.ts:97`; assertion at `rulebook.test.ts:73-75`. |
| Explore rulebook names the handoff | met | `rulebook.ts:72`; assertions at `rulebook.test.ts:45-48`; guidance assertions at `explore-guidance.test.ts:168-175`. |

## Proposal, impact and design decisions

| Item | Result | Evidence |
| --- | --- | --- |
| Tracked approved reference before spec review | met | `delivery-guidance.md:37-41`; `spec-review.md`; rulebook Propose description `rulebook.ts:82`; tests `skill-provider.test.ts:550-583` and `rulebook.test.ts:58-65`. |
| Spec review verifies reference; direction selection is not plan approval; reference/UX changes require renewed approval and review | met | `delivery-guidance.md:37-41,58-64,71-73`; `specs/openspec-delivery-flow/spec.md:29-39,69-133`. |
| Conformance captures final `reviews/ui/` evidence and integration reviewer compares/blocks mismatches/approved deviations | met | `delivery-guidance.md:117-133`; tasks 2.2/2.4; design D2 `design.md:55-69`. |
| Explore hands off selected prototype without writing OpenSpec artifacts | met | `explore-context.md:16`; `rulebook.ts:72`; tests `explore-guidance.test.ts:168-175`, `rulebook.test.ts:45-48`. |
| Guidance, rulebook, tests; regenerate outputs; delivery guidance <=10,240 UTF-8 bytes | met | `delivery-guidance.md` is 10,211 bytes (`Buffer.byteLength` in passing budget test); `regenerated` setup copies match sources via `node scripts/generate.ts --check` (811 files); compiled rulebook `packages/plugin-openspec/lib/rulebook.js` regenerated; biome, validate:repo passed. |
| No new reviewer type/settings/validator, no GIF-order/panel/runtime/setup-architecture change | met | Diff `4cdfe0c64..03b27d957` touches only guidance, rulebook, tests, generated copies and change artifacts; no panel/runtime/config edits. |
| Design D1 tracked reference directory and approval metadata | met | `delivery-guidance.md:37-41`; test assertions `skill-provider.test.ts:552-559`. |
| Design D2 final evidence/comparison without moving GIF | met | `delivery-guidance.md:114-146` keeps GIF step after integration review; comparison evidence clauses at `104-106,117-133`; tests `skill-provider.test.ts:563-583`. |
| Design D3 guidance, rulebook, tests, generated outputs | met | Changed files and commits `092216eaa`, `30c4012a3`, `03b27d957`; narrow tests 30/30; gen check, biome and validate:repo passed. |

## Verification evidence

- Spec review PASS: `reviews/spec-review.md` (reviewed `cf097be8d`, prior blocker closure recorded).
- Lane 1 review PASS: `reviews/lane-1.md` (reviewed `30c4012a3`; 20 assertions checked against
  current guidance; 6 fail when relevant guidance is reverted; 10,211/10,240 bytes).
- Narrow tests after fixes: `skill-provider.test.ts`, `explore-guidance.test.ts`,
  `rulebook.test.ts` — 3 files, 30 tests passed.
- Integration repair verification: `rulebook.ts:82` now explicitly records the tracked approved
  prototype reference before spec review; `rulebook.test.ts:58-63` asserts both recording and
  verification; regenerated compiled and vendored rulebook files match; lane repair re-review PASS
  is recorded in `reviews/lane-1.md`.
- Generation check: `node scripts/generate.ts --check` — 811 generated files match (25 plugins).
- Repository validation: `node scripts/validate-repo.ts` — 1823 files scanned, 25 plugin packages, no
  problems.
- Formatting/lint: `pnpm exec biome check` on touched TS files passed.
- Full gate and final integration review follow in tasks 2.3–2.4; no implementation work remains after
  conformance.
