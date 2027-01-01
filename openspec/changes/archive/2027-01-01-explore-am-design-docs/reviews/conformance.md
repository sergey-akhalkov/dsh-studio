# Conformance

- **Change**: `explore-am-design-docs`
- **Implementation commit**: `847ad905524362e480cfbfe9292bc4cb1efb4660`
- **Plan reviewed at**: `665d384e9` (spec PASS, `reviews/spec-review.md`); lane 1 PASS at
  `reviews/lane-1.md`
- **Final rendered evidence**: `reviews/ui/README.md`, `c4.html`, `uml.html` and screenshots
- **Gate record**: `reviews/full-gate.md`

## Delta requirements and scenarios

| Requirement / scenario | Evidence | Status |
|---|---|---|
| Native answer-me-with-html design guidance — guidance requires native components, explorer and flow groups/steps, smallest useful views, no new renderer/artifact/upstream | `assets/guidance/explore-context.md` (`Native HTML design document`); tests in `test/explore-guidance.test.ts`; diff has no renderer or dependency change | met |
| Relevant multi-level architecture — explorer levels and flow groups/steps, roles/technologies, no artificial UI prototype for internal architecture | Guidance text and assertions in `explore-guidance.test.ts`; C4-like explorer levels in `reviews/ui/c4.html`; screenshots `c4-context.png`, `c4-containers-changes.png`, `c4-components-changes.png`; approved reference `design/approved/index.html` | met |
| Report uses only native diagram components; trivial clarifications need no diagrams | Guidance text and assertions; diff has no new diagram code/raw HTML/CSS/SVG; rendered evidence uses only installed AM components | met |
| Native change semantics — green `+` new, blue `~` changed, red `-` removed, unchanged neutral, relationship markers where supported | Guidance text and assertions; theme role-token test in `design-theme.test.ts`; C4 and UML rendered evidence with badges/colors | met |
| Changed elements use semantic colors; `*` is not a change marker | Guidance text and assertions; C4/er/state screenshots; `*` remains static emphasis in `uml.html` | met |
| C4-like levels are an explicit convention; groups are boundaries, roles/technologies in steps/labels; no typed/validated C4 | Guidance text and assertions; explorer rendered evidence; approved reference is preserved as the convention | met |
| Relationship changes have no blue state — old `-` red plus new `+` green; `~` on a link is rejected | Guidance text and assertions; C4 containers Before/Changes/After screenshots show old direct link removed and new path added; no flow parser change | met |
| UML views stay honest — `class`/`sequence` neutral; marker-capable `state`/`er` used for visible change semantics | Guidance text and assertions; `reviews/ui/uml.html` has zero `data-delta` elements in class/sequence, verified during capture; `uml-class-sequence.png`, state/ER screenshots | met |
| Design diff theme delivery — shipped asset, runtime path appended to Explore guidance, same path for rulebook, other skills unchanged | `assets/themes/design-diff.json`; package `files` entry; shared loader in `src/host/explore-guidance.ts`; `src/host/skills.ts` uses it for Explore only; `explore-guidance.test.ts` and `skill-provider.test.ts`; runtime path resolved from the built vendored module during evidence rendering | met |
| Marker report installs approved palette — copy into confined `.tmp/answers/.am/themes/design-diff.json`, select `theme: design-diff` | Guidance text and assertions; theme asset and package test; evidence render installed the vendored theme asset into scratch `AM_HOME`, README records matching SHA-256; both rendered pages embed/use `design-diff` | met |
| Blue warnings are not change markers — guidance explains shared `--warn`, blue warnings are not change markers, color alone does not carry severity | Guidance text and assertions; `reviews/ui/uml.html` warning callout computed border color `rgb(29, 95, 191)`; `uml-state-er-warning.png` and approved `uml.html` | met |
| Theme installation unavailable — default theme plus disclosed palette limitation in the reply, preserving the chat answer and any otherwise valid report | Guidance text and assertions `state the palette limitation in the reply` and `preserving the chat answer and the report if it is otherwise valid`; behavior is guidance-owned; no renderer fallback code was added | met |
| Approved reference unchanged; deliverable has no new dependency/config/storage | Approved reference diff empty; implementation diff contains only guidance/asset/loader/tests/generated outputs; `package.json` adds one asset entry; no dependency or config change | met |

## Proposal goals

| Proposal goal | Evidence | Status |
|---|---|---|
| Extend Explore guidance with the native design-document recipe and honest C4/UML/color limits | Guidance asset and updated tests | met |
| Ship the approved Design diff theme and its runtime path; confined installation and fallback guidance | Theme asset, loader, shared skill delivery, tests, final rendered evidence | met |
| Keep report lifecycle, Propose/Apply, upstream and scratch confinement unchanged | No changes outside plugin-openspec assets/source/tests, generated outputs and this change; guidance keeps existing rules | met |
| Extend tests and regenerate compiled/vendored outputs | 29 affected tests (8 + 18 + 3), generated outputs, gen check, validate:repo, full gate record | met |
| No breaking changes | Existing suites pass; guidance delivery adds a path line only to Explore; other skills unchanged | met |

## Design decisions and approved reference

| Decision / reference state | Evidence | Status |
|---|---|---|
| D1 native-only visual language in Explore guidance | `explore-context.md`; tests; no raw HTML/CSS/SVG for diagrams | met |
| D2 ship theme as plugin asset with runtime path, shared loader, confined copy | Theme JSON/test, `explore-guidance.ts`, `skills.ts`, guidance; final evidence installed from final vendored output | met |
| D3 warning-token collision is visible | Guidance/tests and blue warning callout screenshot; no upstream token change | met |
| D4 tests + bounded manual rendered evidence, no automated visual runner | `reviews/ui/README.md` and artifacts; integration review pending | met |
| Approved `design/approved/index.html`: three explorer levels, drill-down and return, container Before / Changes / After | Final `c4.html` rendered from the final theme; `c4-context.png`, `c4-containers-changes.png`, `c4-containers-before.png`, `c4-containers-after.png`, `c4-components-changes.png`, `c4-return-context.png` | met |
| Approved `design/approved/uml.html`: neutral class/sequence, state/ER deltas, blue warning callout | Final `uml.html`; `uml-class-sequence.png`, `uml-state-er-warning.png`, state/ER Before/After/Changes screenshots | met |
| Approved `design/approved/design-diff.json` asset identity | Theme asset and vendored copy match approved SHA-256 recorded in `reviews/ui/README.md` | met |

## Checks and limits

- Targeted suites: 29 tests passed (8 guidance, 18 skill-provider, 3 design-theme).
- Full gate on pinned DSH `0.4.0-rc.1`: typecheck, lint, build, gen check, validate:repo,
  affected tests (663 tests in 25 files), composition and installer passed; see
  `reviews/full-gate.md` for the exact results and the external latest-DSH `rc.2` validator
  caveat.
- Final visual evidence was refreshed after the fallback repair and manually inspected at
  1440 × 1000 with the final built/vendored theme; no console errors, no page-level overflow, no
  clipping or overlapping content in the recorded states. This is manual evidence, not automated
  visual regression.
- Guidance tests cannot mechanically prove future model compliance; the lane reviewer's
  non-blocking suggestion to add separate assertions for the hand-authored-diagram prohibition
  and full fallback is noted but not required for conformance. No upstream `answer-me-with-html`
  behavior was changed.
