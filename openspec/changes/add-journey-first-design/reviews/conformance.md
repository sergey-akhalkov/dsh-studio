# Conformance

- **Change**: `add-journey-first-design`
- **Reviewed tree**: merged `add-journey-first-design` branch after lane 1 (`5be9c7906`,
  `6775046ee`) and lane 2 (`0a30798c8`) plus seam edit `105bc6cdb` and generation `ad3cc66c9`
- **Amended plan**: commit `66bc5e8f7203282c6d433b7f892f3e0b5461d379`
- **Checks at conformance**: `openspec validate add-journey-first-design --strict` passes;
  `node scripts/generate.ts --check` reports 894 generated files matching;
  `pnpm exec vitest run packages/plugin-openspec/test packages/plugin-huashu-design/test`
  passes 520 tests; lane-1 and lane-2 reviews PASS with the post-merge seam edit and full-gate
  follow-up fixes verified.
- **Not applicable**: this is a prompt/guidance-only change with no visible product behavior;
  there are no approved prototype states/flows to compare, and the GIF record is task 3.6.

## Proposal goals and non-goals

| Proposal goal / design decision | Evidence | Status |
| --- | --- | --- |
| Add the always-on rule to the existing huashu-design bundle with `alwaysOn: false` opt-out (D1) | `packages/plugin-huashu-design/src/host/index.ts` (`inject`, section `dsh-studio:huashu-design`, order 150, `registerInterfaceRule`, config gate); `catalog-entry.test.ts` default/opt-out test; `registry-precedence.test.ts` local-override test | met |
| Append the plugin-owned DSH interface contract after the language directive, upstream bytes intact (D2) | `src/host/index.ts` (`INTERFACE_CONTRACT`, `content` concatenation); catalog test loading upstream + directive + contract; registry test endsWith contract; metadata/doc test; package/locale/README updates | met |
| Require journey-first design and three complete variants in Explore, with user selection and handoff (D3) | `packages/plugin-openspec/assets/guidance/explore-context.md` Prototype/Approved design handoff/report bullets; `explore-guidance.test.ts` prototyping and handoff tests | met |
| Record and audit the approved journey in delivery, including final integration and GIF repair loops (D4) | `packages/plugin-openspec/assets/guidance/delivery-guidance.md` journey, spec-review, integration, GIF and PR items; `skill-provider.test.ts` journey-first/final-audit test; `rulebook.ts` Propose/Apply summaries; `rulebook.test.ts` | met |
| Raise the delivery-guidance ceiling to 11,264 bytes and keep complete policy (D5) | `specs/openspec-skills/spec.md` delta; `delivery-guidance.md` measures 11,263 UTF-8 bytes; budget assertion in `skill-provider.test.ts`; generated copies | met |
| Rulebook, tests, metadata, generated outputs and docs updated without new plugin/skill/row | `rulebook.ts`, rulebook tests, README row, package manifests/locale, `pnpm build` and `pnpm generate` outputs committed | met |
| No upstream huashu change, no new plugin/skill/reviewer/validator, Remote agents untouched | Diff from base `a914f7ec2` touches only plugin-huashu-design, plugin-openspec, README, pnpm-lock and this change; upstream bytes remain unchanged per tests; no Remote agents path in diff | met |
| No mandatory prototype reference or GIF for this guidance-only change | Design.md Non-Goals and Feasibility; no UI runtime changes; GIF decision is recorded in task 3.6 | met / pending record |

## `packaged-skills`

| Scenario | Evidence | Status |
| --- | --- | --- |
| Always-on interface rule — Default registration | `catalog-entry.test.ts` default/opt-out test asserts section name/order/content, 675 UTF-8 bytes / 169 estimated tokens, and `Don't Make Me Think`/variant/selection/repair/suspension clauses; `src/host/index.ts` always registers unless opted out | met |
| Always-on interface rule — Upstream package missing | `catalog-entry.test.ts` no-upstream test: provider list empty, section still registered | met |
| Always-on interface rule — Local skill override | `registry-precedence.test.ts` local-copy test resolves local body and asserts the interface rule remains registered | met |
| Always-on interface rule — Configuration opt-out | `catalog-entry.test.ts` default/opt-out test: `alwaysOn: false` keeps provider and removes only the section | met |
| DSH interface contract — Loaded contract | Catalog test: upstream body unchanged, language directive then contract; contract assertions cover journey, variants, selection, DMMT, pixel-perfect consistency and in-use repair; no network test | met |
| DSH interface contract — Three standalone prototypes | Contract assertions in catalog test; contract text in `src/host/index.ts` says three clickable variants and report embed limit never reduces them | met |
| DSH interface contract — Local skill override | `registry-precedence.test.ts` local-copy test loads local body without adapter contract; interface rule remains registered | met |

## `session-guidance`

| Scenario | Evidence | Status |
| --- | --- | --- |
| Bounded prompt cost — Within budget | `catalog-entry.test.ts` measures the registered section at 675 UTF-8 bytes and 169 estimated tokens, under 800/200; budget documented in `specs/session-guidance/spec.md` | met |
| Bounded prompt cost — Over budget | The same test asserts the budget limit; the plugin test fails with measured values if exceeded | met |

## `openspec-explore`

| Scenario | Evidence | Status |
| --- | --- | --- |
| Journey-first prototype selection — UX-affecting change | `explore-context.md` Prototype bullet requires one journey and at least three complete clickable variants; `explore-guidance.test.ts` prototyping test asserts it | met |
| Journey-first prototype selection — Structurally different variants | Guidance requires shared story/data/product language, structural difference, relevant states, and never below three; same test asserts wording | met |
| Journey-first prototype selection — User chooses before handoff | Guidance requires waiting for one complete choice and reports path/states/decision; Explore handoff test asserts handoff fields; no project writes | met |
| Journey-first prototype selection — Report embed and standalone files | Guidance keeps one bounded report embed and separate three standalone interactive scratch files; Explore report/verification test asserts | met |
| Journey-first prototype selection — No user-visible effect | Guidance retains exemption for internal architecture/refactoring with no meaningful visible behavior; Explore report test asserts | met |
| Self-evident path and product fidelity — Self-evident state | Guidance requires DMMT, self-evident next action/result, waiting vs success, recovery; prototyping test asserts | met |
| Self-evident path and product fidelity — Product-native visual result | Guidance requires product components/tokens/typography/copy, no foreign details and product consistency; prototyping test asserts | met |
| Self-evident path and product fidelity — Defect before approval | Guidance requires repairing visible UI defects/avoidable friction before offering a variant; prototyping test asserts | met |

## `openspec-delivery-flow`

| Scenario | Evidence | Status |
| --- | --- | --- |
| Journey-first delivery contract — Direct Propose or Update | `delivery-guidance.md` journey paragraph requires three variants and user choice before spec review and implementation, with direct Propose/Update cannot bypass; `skill-provider.test.ts` final-audit test asserts these clauses | met |
| Journey-first delivery contract — Recorded journey and selection | Delivery guidance lists outcome, entry, steps, actors, handoffs, waits, recovery, boundaries, selected variant, evidence of three variants and one choice, and blocking missing/contradictory records; spec-review item checks recorded journey/user-choice evidence; assertions covered | met |
| Journey-first delivery contract — Small and non-UX changes | Guidance applies to UX-affecting changes while retaining internal non-visible exemption; test asserts material boundary and existing guidance exemption | met |
| Journey-first delivery contract — Polish and material UX change | Guidance allows polish without new variants and requires approval/spec review for material changes; test asserts both | met |
| Journey-first delivery contract — Spec review verifies the journey | Delivery spec-review item 2 now requires recorded journey and user-choice evidence; test asserts it; existing test-run validity passes | met |
| Integration review audit — Visible UI defect | Guidance requires audit of final rendered UI and whole user journey against DMMT and product consistency; concrete visible defects/justified in-scope simplifications block PASS; test asserts all clauses; integration pass is a manual review gate | met |
| Integration review audit — Journey friction | Same audit clause covers whole user journey; existing comparison/missing-evidence blockers retained and tested | met |
| Integration review audit — Clean UI and journey audit | Review record requirement and criteria in guidance; the independent integration-review task will record the verdict (task 3.5) | met pending gate execution |
| Integration review audit — Reviewer reports, author repairs | Guidance requires repair/re-review after code changes; original PASS-invalidation rule retained; test asserts final audit block/repair/re-review wording | met |
| GIF-stage audit — Recording-time audit | Delivery guidance requires live path and saved GIF inspection for alignment, spacing, typography, control states, copy, feedback, steps, waits, handoffs and recovery; test asserts checklist | met |
| GIF-stage audit — Fix before final GIF and PR | Guidance requires fixing findings, rerunning checks, repeating integration review after code changes and re-recording the final GIF before PR; test asserts the repair/re-review/re-record clauses; guidance retains PR-blocking rules | met |
| GIF-stage audit — No masking or stale recording | Guidance forbids hiding rough steps or attaching a stale GIF and applies same rule to PR updates; test asserts | met |
| GIF-stage audit — Open PR update | Guidance applies the same audit/review/re-record rule to PR updates; test asserts | met |
| GIF-stage audit — Material UX change during the audit | Guidance requires approval/spec review for material changes and keeps polish boundary; test asserts | met |
| GIF-stage audit — No visible behavior | Guidance says none: state why GIF is not applicable; test asserts; this change records its own GIF-not-applicable decision in task 3.6 | met |

## `openspec-skills`

| Scenario | Evidence | Status |
| --- | --- | --- |
| Delivery guidance addendum — Three skills load the delivery guidance | Existing `skill-provider.test.ts` guidance append/load tests; unchanged loading flow in `src/host/skills.ts` | met |
| Delivery guidance addendum — Other skills stay separate | Existing test-only-Explore-and-task-skills assertions; no change to loader boundaries | met |
| Delivery guidance addendum — Idle prompt stays clean | Existing test asserts guidance absent from idle catalog/prompt; no behavior change | met |
| Delivery guidance addendum — Runtime update does not stale guidance | Existing materialization/cache tests reload current asset; no loader change | met |
| Delivery guidance addendum — Delivery guidance budget | `skill-provider.test.ts` asserts at most 11,264 UTF-8 bytes; asset measures 11,263; LF and final newline asserted in existing test | met |
| Delivery guidance addendum — PR branch freshness rule | Existing delivery guidance PR rule and existing test assertions for target branch fetch/merge/confirm and final serial-group task remain intact | met |

## Test and check evidence

- Huashu tests: `pnpm exec vitest run packages/plugin-huashu-design/test` — 15 tests passing;
  includes registration/opt-out, upstream bytes + directive + contract order, metadata, local
  override, budget assertions and the skills-only prompt-service probe.
- OpenSpec tests: `pnpm exec vitest run packages/plugin-openspec/test` — 505 tests passing;
  includes Explore guidance (8), skill provider (19), rulebook (9) and other existing coverage.
- Combined affected suites after regeneration — 520 tests passing.
- `node scripts/generate.ts --check` — 894 generated files matching.
- `openspec validate add-journey-first-design --strict` — valid.
- Lane reviews: `reviews/lane-1.md` (PASS, commits `5be9c7906`, `6775046ee`, plus follow-up
  PASS reviews for `d15c74f02` and `fc8e97fad`),
  `reviews/lane-2.md` (PASS, lane commit `0a30798c8`; post-merge seam edit PASS from
  `lane-reviewer-journey-design-2f` for `105bc6cdb`).
- No blocking gap found. Task 3.4 records the full gate, task 3.5 the independent integration
  review, and task 3.6 the GIF-not-applicable record.
