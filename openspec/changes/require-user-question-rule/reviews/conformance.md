# Conformance

- **Change:** `require-user-question-rule`
- **Code commit:** `20fda805803c28189402aafb63496b79caf27faa` (post-rebase)
- **Gate commit:** `7a7bcb0ef6fe3446a71e78b3d2fafe60a2615e57`
- **Base:** `eb78eab4d7c531c752b3b8f950002825719c4cf0` (`11.0.0-rc123`, pinned DSH `0.4.0-rc.2`)
- **Date:** 2026-12-30

## Evidence

- Delivered asset: `packages/plugin-working-principles/assets/working-principles/contract.md`.
- Plugin metadata: `packages/plugin-working-principles/package.json`, `packages/plugin-working-principles/locale/en.json`.
- Tests: `packages/plugin-working-principles/test/prompt.test.ts` (9), `budget.test.ts` (3), `skill-provider.test.ts` (10) — **22/22 passed**.
- Full gate: `pnpm verify:changed` — **181 tests passed in 12 files**, including the three package suites and setup integration suites; details in `reviews/full-gate.md`.
- Budget: raw contract **1,836/1,860 bytes**; rendered section with footer **1,974/2,000 bytes**, **493.5/500 estimated tokens**.
- Delivery: `skill-provider.test.ts` verifies one default-on section at order 110; `alwaysOn: false` produces zero sections while retaining the `verify-change` provider.
- Generated copy: `pnpm gen` changed only the three vendored working-principles files; `pnpm gen:check` reports 928 generated files match. SHA-256 hashes of vendored contract, manifest and locale equal their sources.
- Scope check: cumulative diff `eb78eab..7a7bcb0` contains only the change folder, the four source/test/metadata areas under `packages/plugin-working-principles`, and the three vendored setup files. No changes to `explore-context.md`, `delivery-guidance.md`, runtime/UI code, dependencies or other workflows.
- Platform refresh: the branch was rebased onto `eb78eab4d` with pinned DSH `0.4.0-rc.2`; `design.md` and `spec-review.md` record the rc.2 source evidence and the installed rc.1 runtime. The three package suites stayed green after rebase.

## Seam pass

A bounded change-scoped seam pass inspected the cumulative diff for duplicate mechanisms, state,
rules or unnecessary adapters. Result: **no safe simplification**. The change adds one guidance
rule, its assertions, metadata and generated copies; every clause of the rule maps to a delta-spec
requirement and every touched file is required for delivery or verification. Tests remain green and
no runtime code is added.

## Delta requirement matrix

### working-contract-fallback

| Requirement / scenario | Implementation and evidence | Status |
|---|---|---|
| Universal decision-question rule | `contract.md` decision bullet; `prompt.test.ts` universal-rule test; `budget.test.ts`; `skill-provider.test.ts` section assertions | met |
| Decision uses native card | `contract.md` (`ask_user_question`, self-contained card, focused question/batch, benefit/cost, conditional `(Recommended)` and rationale, `multi_select`, free text); `prompt.test.ts`; existing DSH card accepted as owner-approved UX reference | met (text/delivery; live model compliance not verified) |
| Known options without a grounded recommendation | `contract.md` (`if a recommendation is grounded... omit ungrounded options or recommendation and invent neither`); `prompt.test.ts` assertions | met |
| Open-ended question | `contract.md` (ungrounded options/recommendation omitted, no invention); delta allows stating why only the user can choose; `prompt.test.ts`; permissive explanation is not mandatory and design D2 is aligned | met |
| Preselection, skip and pending are not answers or consent | `contract.md` (`not an answer or consent`); `prompt.test.ts`; `skill-provider.test.ts` (`not an answer or consent`) | met |
| Tool is unavailable | `contract.md` (`Text fallback keeps the same structure`); `prompt.test.ts` | met |
| No extra approvals | `contract.md` (`no new approvals`); `prompt.test.ts` | met |
| Active workflow forbids questions | `contract.md` precedence line (`governs presentation of allowed questions`); `prompt.test.ts` | met |
| Fallback contract precedence and budget | `contract.md` first line; `prompt.test.ts`; `budget.test.ts` raw cap; `skill-provider.test.ts` rendered cap; measured 1,974/2,000 bytes and 493.5/500 tokens | met |
| OpenSpec workflow active | Precedence line in `contract.md`; `prompt.test.ts`; no runtime workflow branch added | met (text contract) |
| Session without an active workflow | Plugin registers the section by default at order 110; `skill-provider.test.ts` | met |
| Contract budget exceeded | `budget.test.ts` asserts raw <=1,860 and `skill-provider.test.ts` asserts rendered <=2,000; failure messages name owner and measured size | met |
| Fallback safety rules | Existing scope/evidence/worktree clauses remain; material-ambiguity trigger restored in `contract.md` and asserted in `prompt.test.ts` | met |
| Unapproved scope expansion | `contract.md` `Stay within the task; ask before expanding scope...`; `prompt.test.ts` | met |
| Material ambiguity | `contract.md` `unverifiable choice changing scope or acceptance requires one focused question`; `prompt.test.ts` | met |
| Claim without evidence | `contract.md` evidence line; `prompt.test.ts` | met |
| Fallback opt-out and suspension | `skill-provider.test.ts` (`alwaysOn: false` removes sections, keeps `verify-change`); footer assertions for `stop working principles`, `normal mode`, `alwaysOn: false` | met |
| Always-on disabled | `skill-provider.test.ts` opt-out test | met |
| Row disabled | Plugin registration and existing package lifecycle; no source change; opt-out behavior covered | met |

### session-guidance

| Requirement / scenario | Implementation and evidence | Status |
|---|---|---|
| Bounded prompt cost | Delta updates working-principles budget to 2,000 bytes/500 tokens; `budget.test.ts` raw cap 1,860; `skill-provider.test.ts` rendered cap 2,000; measured 1,974 bytes/493.5 tokens | met |
| Within budget | Same measurements and passing tests | met |
| Over budget | Test assertions fail with owner and measured size when exceeded | met |

## Proposal goals and design decisions

- **General rule in working-principles:** `contract.md` delivers the rule through the existing default-on section; `skill-provider.test.ts` verifies registration and opt-out.
- **Options, consequences and recommendation in every workflow:** rule bullet and precedence line; test assertions cover options/benefit/cost, conditional recommendation, unknown facts, non-consent, fallback and no extra approvals.
- **Budget:** owner approved 2,000 bytes/500 tokens; rendered 1,974 bytes/493.5 tokens; both budget specs updated in delta.
- **D1–D5:** D1 universal placement and D2 explicit precedence/open cases are in the delivered text; D3 rule contents/markers are in the bullet; D4 budget and metadata are implemented and generated; D5 tests pass.
- **Owner decisions:** scope substitution, UX reference waiver and budget increase are recorded in `design.md`; the existing DSH question card is the approved reference, with no new variants/GIF.
- **Behavioral smoke check (task 2.3):** live model compliance in a normal session, Explore and another active workflow could not be checked from this hosted session without loading the updated plugin into a profile and restarting/reloading. The limitation is recorded; no live compliance claim is made. Unit and integration checks verify delivery, text, budget, generated copies and opt-out mechanics.

## Result

All delta requirements and scenarios have implementation/test or recorded owner-waiver evidence.
No conformance gaps remain within the verified scope; live model behavior remains an explicit
verification limitation.
