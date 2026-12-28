# Conformance

Change `add-openspec-reviewers` at final commit `197bdb397` (upstream merge `7ddbc1e4e`, including
code-first docs removal and rc67/fresh-main/human-merge guidance; `197bdb397` additionally fixes
the upstream observability test that still read the removed `docs/plugins.md`, outside the change's
reviewer scope).

## Delta requirements and scenarios

| Requirement / scenario | Status | Evidence |
| --- | --- | --- |
| Reviewer preferences and defaults — existing profile has no reviewer config | met | `packages/plugin-openspec/test/reviewers.test.ts` (`defaults every review kind to Codex`, `keeps existing runtime config fields`); `Config` defaults in `src/host/config.ts`. |
| Reviewer preferences and defaults — each review kind has its own preference | met | `reviewers.test.ts` (`keeps each review kind preference`); `src/host/reviewers.ts` `normalizeReviewerPreferences`; `skill-provider.test.ts` custom integration preference. |
| Reviewer preferences and defaults — unknown reviewer ID rejected | met | `reviewers.test.ts` (`keeps each review kind preference and rejects an unknown ID`); schemastery schema rejects it. |
| Reviewer preferences and defaults — fresh setup receives explicit Codex defaults | met | `packages/setup/defaults.yml` `dsh-studio-openspec` row; `scripts/test/openspec.test.ts` defaults guard passes 12/12. |
| Reviewer tool mapping and availability — current profile without Claude | met | `rulebook.test.ts` `reports native Subagent available through its registered spawn provider` checks Codex tool plus `spawn` provider yields `['codex','subagent']`; `panel.test.ts` settings test expects options Codex and Subagent and no Claude; actual isolated-host demo showed Codex and Subagent options with Claude absent. Docs state no automatic provider install. |
| Reviewer tool mapping and availability — registered reviewer is not logged in | met | Availability is based only on registered tool names in `src/host/reviewers.ts` and `rulebookReviewerView`; `rulebook.test.ts` route tests use a registry-only predicate and no auth probe; `skill-provider.test.ts` covers technical-failure fallback wording. |
| Reviewer tool mapping and availability — tools service unavailable | met | `rulebook.test.ts` tests `ctx.get('tools')` absent, throwing `get()` and throwing `getAll()`; each returns `reviewers.status: 'unavailable'` with workflows/runtime intact. |
| Effective reviewer resolution and fallback order — default Codex available | met | `reviewers.test.ts` (`resolves only Host-effective reviewers...`); `rulebook.test.ts` ready route; `skill-provider.test.ts` generated routing uses `subagent_codex`. |
| Effective reviewer resolution and fallback order — external fallback precedes Subagent | met | `reviewers.test.ts` Claude-only and Subagent-only cases; `reviewers.test.ts` `puts the preferred reviewer first...`; `skill-provider.test.ts` default fallback order. |
| Effective reviewer resolution and fallback order — saved preference survives outage | met | `reviewers.test.ts` saved Claude unavailable resolves Codex while saved value stays Claude; `panel.test.ts` `keeps a saved unavailable preference visible...`; no code writes fallback back to config. |
| Effective reviewer resolution and fallback order — native Subagent available via spawn provider | met | `rulebook.test.ts` `reports native Subagent available through its registered spawn provider` checks Codex tool plus `spawn` yields `['codex','subagent']`; `rulebook.test.ts` `does not treat registered Codex or Claude providers as substitutes for their tools` covers both negative cases. |
| Effective reviewer resolution and fallback order — no reviewer backend registered in Host | met | `reviewers.test.ts` `reports no Host-effective reviewer when nothing is registered`; `reviewerRouteLabel` renders `No registered reviewer`; guidance test covers no-callable-tool no-PASS rule. |
| Effective reviewer resolution and fallback order — Host-effective tool hidden in session | met | Guidance explicitly separates Host registration from session callability (`reviewers.test.ts` generated block test; `skill-provider.test.ts` loaded content test); settings copy states availability reflects tools registered in this profile, not the current preset. |
| Effective reviewer resolution and fallback order — findings do not change reviewer | met | `reviewers.test.ts` generated block requires the same reviewer after findings; `skill-provider.test.ts` loaded content test checks the phrase; the generated guidance repeats the rule. |
| Reviewer secret redaction — non-Codex reviewer receives a request | met | `delivery-guidance.md` author/reviewer independence bullet and generated routing block; `skill-provider.test.ts` asserts both static and generated text require redaction for Claude and Subagent. |
| Reviewer secret redaction — fallback or repeated round carries changed inputs | met | `reviewers.test.ts` generated block asserts `fallback and a repeated round`; `skill-provider.test.ts` loaded content includes that clause; static guidance requires redaction before every reviewer call and again for changed inputs and prior findings. |
| Generated reviewer routing — default routing names concrete tools | met | `skill-provider.test.ts` loads propose/update/apply with the default config and checks all three kind lines, tool names and fallback order. |
| Generated reviewer routing — custom preference changes first tool | met | `reviewers.test.ts` `changes the first tool...`; `skill-provider.test.ts` `uses a changed reviewer preference on the next load` checks integration starts with Claude while spec stays Codex. |
| Generated reviewer routing — fallback disclosed, not silently attributed | met | `reviewers.test.ts` and `skill-provider.test.ts` assert preferred/actual/reason wording and the review-record disclosure requirement in the delivered guidance. |
| Generated reviewer routing — no tool callable in session | met | `reviewers.test.ts` generated block and `skill-provider.test.ts` loaded content require reporting incomplete review, no self-review, no PASS. |
| Generated reviewer routing — routing block stays bounded | met | `reviewers.test.ts` and `skill-provider.test.ts` iterate all 27 preference combinations and assert `<= 2,048` UTF-8 bytes; `skill-provider.test.ts` existing static-asset budget checks `<= 10,240` bytes. |
| Generated reviewer routing — guidance applies only to task skills | met | `skill-provider.test.ts` loads all six skills: only propose/update/apply contain delivery guidance and routing; Explore/archive do not; catalog descriptions stay from upstream mock; `rulebook.test.ts` workflow notes unchanged shape. |
| Generated reviewer routing — later load sees preference change | met | `skill-provider.test.ts` mutable preference getter: first and second loads differ while the first returned body is unchanged. |
| Editable reviewer settings — controls show available choices | met | `panel.test.ts` `shows reviewer controls with only available tools and default Codex values` checks three selects, values Codex, options only Codex/Subagent, Save disabled initially. |
| Editable reviewer settings — saved unavailable preference stays visible | met | `panel.test.ts` saved Claude test checks disabled saved option and separate Host-effective fallback; missing-form test checks saved Claude text without pretending Codex is saved. |
| Editable reviewer settings — save writes only reviewer changes | met | `panel.test.ts` Save test expects exactly `[{op: 'set', path: ['reviewers','lane'], value: 'subagent'}]` with revision 7; `reviewer-settings.ts` builds only changed reviewer keys. |
| Editable reviewer settings — stale write is rejected | met | `panel.test.ts` rejected-save test keeps the draft and Discard restores saved values; new-revision test sends old revision 3 after revision 4 arrives and Discard loads revision 4 values. |
| Editable reviewer settings — profile or form not writable | met | `panel.test.ts` read-only profile test disables selects/Save and shows read-only reason; missing-form test shows read-only-form reason, Host route facts and no selects. |
| Reviewer settings preserve read-only rulebook — availability fails | met | `rulebook.test.ts` registry failure tests keep workflows/runtime; `panel.test.ts` unavailable-reviewer section shows error with retry and RulebookSettings passes rulebook to `RulebookView`; existing rulebook render test covers the read-only rulebook. |
| Reviewer settings preserve read-only rulebook — no side effects | met | `rulebook.test.ts` asserts no runtime acquire/refresh calls; rulebook route only reads typed registry and runtime status; client reads only `fetch(RULES_PATH)` and writes only through explicit Save (`panel.test.ts` Save disabled until change). |
| Reviewer settings preserve read-only rulebook — no live session | met | `rulebook.test.ts` route tests call `GET /rules` without a session id or workspace and receive 200; the route has no session dependency. |
| Reviewer settings actual form and save | met | Isolated-host run on the final UI tree (`c39f66921`) against a throwaway `DSH_HOME` with the local setup and Codex provider: the existing OpenSpec row page showed three editable selects; the GIF shows the Lane review dropdown open with only Codex and Subagent (no Claude), and programmatic checks confirmed Codex/Subagent only for every select. Integration showed saved unavailable Claude with Codex fallback; Lane changed from saved Codex to Subagent, Save succeeded with `Reviewer preferences saved.` and refreshed Host-effective routing to `Subagent (subagent)`; the new Subagent tool-route note is visible. See `reviews/gif-evidence.md` and `reviews/reviewer-settings.gif`. |

## Proposal goals, non-goals and design decisions

| Item | Status | Evidence |
| --- | --- | --- |
| Preferred reviewer per review kind with deterministic fallback | met | `src/host/reviewers.ts`; `reviewers.test.ts`; generated guidance in `skills.ts`; config schema descriptions. |
| Delivered guidance names concrete tools and preserves independence/redaction/no-PASS | met | `delivery-guidance.md`, `formatReviewerRouting`, `skill-provider.test.ts` loaded-content assertions. |
| Editable settings on the existing OpenSpec row page; read-only rulebook preserved | met | `src/client/index.tsx` `ReviewerSettingsSection`; `panel.test.ts`; `rulebook.ts` additive reviewer view; settings copy. |
| Existing configs remain valid with Codex defaults | met | `Config({})` and missing-field tests; `normalizeReviewerPreferences` defaults; setup defaults guard. |
| Setup defaults, manifest files and generated surfaces | met | `packages/setup/defaults.yml`; `scripts/test/openspec.test.ts`; package `files` manifest test in `reviewers.test.ts`; generated outputs are produced and checked in tasks 3.2/3.3. |
| D1 reviewer IDs map to tools, not LLM model IDs | met | `REVIEWER_TOOLS` and the config schema field descriptions; `Config` enum; settings copy calls Subagent a tool route; no provider model selection added. |
| D2 Host-effective is backend registration and not per-session callability | met | `resolveReviewerRouting` accepts only the Host registration predicate; `rulebookReviewerView` checks the reviewer tool and, for native Subagent, its `spawn` provider; `rulebook.test.ts` provider test, throwing-registry tests and guidance/settings copy distinguish the Host view from session callability. |
| D3 fallback is a guidance contract; no scheduler or enforcement service; settings copy states the limit | met | No new service or engine added; guidance text and tests define fallback/disclosure; `panel.test.ts` asserts the settings copy says routing is guidance, not technical enforcement, and does not enforce a read-only reviewer boundary; the settings copy and generated guidance state the prompt-level limit. |
| D4 generated block placement, load-time generation and 2,048-byte bound | met | `OpenSpecSkills.get` ordering tests; mutable-load test; 27-combination bound tests; static asset 10,240-byte test. |
| D5 existing settings page uses Host config form; reviewer fields volatile; `/rules` additive view; unavailable state | met | `Config` marks the three reviewer fields `.volatile()` and `reviewers.test.ts` asserts the schema flags and unwraps live getters; `ReviewerSettingsSection` uses `form.state`/`form.mutate`; panel mutation/conflict/read-only tests; isolated-host demo showed editable selects and a saved change; rulebook route tests cover the additive view. |
| D6 Codex defaults in plugin and setup; new modules publishable; generated copy check | met | Plugin schema defaults; setup defaults + guard; manifest assertion for `lib/config.*` and `lib/reviewers.*`; `pnpm build`/`pnpm gen` produced and vendored all new modules; both built and vendored `lib/index.js` imported with `apply`, `Config` and `registerRulebookRoute`. |
| Non-goal: hard read-only enforcement | met | No permission-mode or provider code changed; guidance and settings copy explicitly describe the prompt-level limit. |
| Non-goal: pin Subagent to a specific DeepSeek model | met | No model route added; the settings copy and UI label Subagent as the native tool route, not a fixed model. |
| Non-goal: live rewrite of loaded skill or always-on prompt section | met | `OpenSpecSkills.get` builds on load; no prompt section added in `skills.ts`; next-load test and docs. |
| Non-goal: automatic provider installation or new review engine | met | No Codex/Claude dependency or install logic added; no new Host service; config only chooses existing reviewer tools. |

## Serial gate evidence

Final gate on `7a78d27a0` (integrated code/guidance of `c39f66921` plus the test-only fix
`197bdb397`; generated outputs had no diff after `pnpm build` and `pnpm gen`):

- `pnpm check`: exit 0; 225 test files passed, 3241 tests passed, 3 skipped (3244 total).
- `pnpm gen:check`: exit 0; 805 generated files match (25 plugins).
- `pnpm validate:repo`: exit 0; 1805 files scanned, 25 plugin packages, `AGENTS.md` 12923 bytes
  (budget 16000), no problems.
- `pnpm validate:composition`: exit 0.
- `pnpm validate:installer`: exit 0; `install.ps1` enables the setup on DSH 0.4.0-rc.1.

The gate initially exposed an upstream regression after `origin/main` removed `docs/`: the
observability test still read `docs/plugins.md`. Commit `197bdb397` inlined the custom-signal
example in `packages/plugin-observability/test/signal-map.test.ts` (outside reviewer scope); the
full gate then passed.

Fresh read-only reviews on `c39f66921` passed for the plan (`reviews/spec-review.md`), lane 1
(`reviews/lane-1.md`) and lane 2 (`reviews/lane-2.md`), confirming closure of all prior findings
and the code-first adaptation; the later test-only fix does not touch their reviewed scope. The
final GIF was captured on the merged tree with the Lane dropdown open (Codex/Subagent only, no
Claude), saved unavailable Claude with fallback, a real Save from Codex to Subagent, and the new
Subagent tool-route note. No gaps remain in the delta scenarios, proposal goals or design
decisions. Fresh integration review on `f72771edd` returned PASS (`reviews/integration-review.md`);
all 31 scenarios, proposal goals and D1–D6 are met, with no new deferred blocking findings.
