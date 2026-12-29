# Spec Review

- **Change**: `explore-am-design-docs`
- **Reviewers**: preferred `subagent_codex` used with fresh read-only non-author sessions
  `codex-spec-review` (initial) and `codex-spec-rereview` (repair check); author is `lead`.
  `subagent_codex` returned no follow-up channel, so the repair round used a fresh session, allowed
  by the routing rule when the same context is unavailable.
- **Base**: `0f92a84a0a10727ea6838d86095c5e04a28b1429`
- **Reviewed commit**: `665d384e981533072865e91770df7ee86d6a31d2`
- **Verdict**: PASS

## Findings and closure

The initial review at `c1e665774` returned three blocking findings:

1. The warning-token collision was in `design.md` but not in the delta spec or the guidance-test
   task. The guidance now has the observable `Blue warnings are not change markers` scenario, and
   task 1.1 explicitly requires tests for the shared `--warn` explanation and the prohibition on
   using color alone for severity.
2. Final rendered/interaction evidence from the built tree was not task-scoped. Design D4 and task
   2.2 now require a bounded manual check using the final shipped theme copy and installed AM
   0.6.6: explorer levels and return, Before / Changes / After, neutral `class`/`sequence`,
   marker-capable `state`/`er` and the blue warning callout. HTML, screenshots and a README naming
   commit, viewport, theme and scenarios go under `reviews/ui/`. Tasks 2.3–2.5 require comparison
   with the approved reference, refresh after changed inputs and blocking unexplained differences;
   no new renderer or automated visual runner is introduced.
3. The full gate omitted the composition and installer validators selected by the plugin manifest
   change. Task 2.4 now runs and records `pnpm validate:composition` and `pnpm validate:installer`
   alongside `pnpm verify:changed`, generated-output checks and the affected tests.

The repaired commit `665d384e9` changed only `design.md`, the delta spec and `tasks.md`. The
approved reference in `design/approved/` stayed identical (tree
`22ee93b9ac230be0c18082994e14c97fd169cc7a`). The fresh read-only re-review confirmed closure of all
three findings with no new blocking gap. It checked the plan against the main Explore contract,
delivered guidance, skills loader, manifest, answer-page adapter, affected-test selection, release
workflow and the installed upstream 0.6.6/contract sources; it confirmed the native mechanism is
executable without changing upstream.

`openspec validate explore-am-design-docs --strict` reported the change valid before this review
record was committed. Reviewers did not write files, run tests or render pages. This PASS covers
the specification and plan only, not implementation, visual acceptance or review of future code.
Spec review is a precondition for implementation and is not a checkbox in `tasks.md`.
