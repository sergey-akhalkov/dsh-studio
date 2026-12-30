# Lane 3 review record

- Change: `redesign-dependencies-automation`
- Lane: 3 — settings UI, prompt assets, locale, rendered evidence and GIF
- Implementation commits: `d10e614fd`, UI follow-up `7a8fcee51`, final client sync/portability `6b4d322ab`, evidence refresh `fc959988c`
- Integration commits: `fe1e3eb4e`, `d2d62f027`, `6b4d322ab`, `fc959988c`
- Reviewers (independent read-only Codex sessions, none authored the plan or lane):
  - round 1 `codex-lane-3-review` at `55198dd4d` — BLOCKED
  - round 2 `codex-lane-3-rereview` at `fc959988c` — PASS
- Preferred reviewer routing: Codex. Redaction: requests contained only repository paths, commits, and planning text; no secrets, tokens, keys, or credentials.

## Verdict

PASS at `fc959988c` — no blocking findings.

## Blocking finding and closure

1. When status loaded before configForms, the stored frequency was not transferred into the draft (`monthly` config rendered as `weekly` with Save enabled). The page compared the draft against the new config and misread it as a user edit. Closed:
   - draft sync now runs when form config is `ready` and revision changes, using an `edited` ref set only by real user handlers and reset on Save/Cancel;
   - a regression test reproduces loading → status ready → config ready and verifies `monthly` plus disabled Save;
   - user edits remain protected from incoming config updates.

## Additional fixes verified during the round

- Removed the page-mode hero/title/lead duplication against the DSH plugin wrapper; locale meta descriptions shortened to one sentence matching the approved prototype.
- Localized known placement reason strings in Russian UI; unknown diagnostics remain visible.
- Real DSH Web Host inspection found the `std:timer` runtime failure after save; fixed in Lane 2 and verified through real save/reload and all UI states.
- Portable `winPath` test helper preserves values while removing drive-path literals flagged by repository validation.

## Evidence and checks

- Reviewer rerun: `pnpm exec vitest run packages/plugin-dependencies/test/client packages/plugin-dependencies/test/assets` — 43/43 tests passed (5 files); `node scripts/validate-repo.ts` — 2204 files, no problems; `tsc -p tsconfig.check.json --noEmit --incremental false` passed; biome only 3 informational `useTemplate` notices on test helper.
- Prompt assets reviewed for all required policies; bootstrap-only admission, update/closed-PR/checkout/publication policies and escalation instructions preserved.
- Prototype, all 13 PNG states, interaction notes, and all 7 GIF frames reviewed: real Plugins → Dependencies → Configure → selection → frequency → Save → reload-persisted flow present; duplicate hero removed; no visible overflow at 900 px; states error/unavailable/unknown/removed/confirmed/escalations present; fixture-only data, no credentials or unrelated sessions.
- Non-blocking note from reviewer: temp fixture paths in screenshots include the operating-system user name; no credentials were found. Resolved after PASS by recapturing all PNGs and the GIF from the unchanged UI build with neutral fixture paths (`X:\alpha-repo`, `X:\beta-repo`, `X:\notes`); no code changed after the PASS commit.
