# Integration Review

- **Reviewer**: Codex, fresh read-only subagent session `integration-final2`
- **Reviewed commit**: `f72771edd` (integrated code/plan commits `c39f66921` and `197bdb397`; upstream merge `7ddbc1e4e`)
- **Scope**: complete `add-openspec-reviewers` plan, conformance matrix, fresh spec/lane review records, source and tests, published `lib/**` and vendored setup copy, gate log, and all four GIF frames
- **Verdict**: PASS

## Result

The reviewer found no blocking gap or contradiction on the final tree. All seven delta requirements
and all 31 scenarios are met by implementation, tests, guidance and UI evidence; proposal goals and
non-goals and design decisions D1–D6 are covered. The reviewer confirmed:

- Reviewer preferences and Codex defaults, per-kind values, unknown-ID rejection, setup defaults
  and the repository guard.
- The reviewer-to-tool mapping, Host-registration availability, native Subagent availability
  through its registered `spawn` provider only (Codex/Claude require their tools), registry failure
  handling, and selectable-option filtering.
- Ordered fallback, saved-preference preservation, Host-effective versus session-callable
  separation, same-reviewer repair rounds and no self-review/PASS for incomplete review.
- Secret redaction before every reviewer call, including Claude/Subagent, fallbacks and repeated
  rounds; generated routing placement, exclusions, next-load behavior and byte bounds (maximum
  1,437/2,048 bytes across all 27 combinations; static guidance 9,712/10,240 bytes).
- Editable reviewer selects through volatile config fields and the Host form with dirty-key
  mutations, revision conflict, Discard, read-only/unavailable states, post-Save refresh, saved
  unavailable Claude shown with fallback, and independent read-only rulebook/runtime behavior.
- All 35 published files match the vendored setup copy, built and vendored Host entries import, and
  the merged upstream fresh-main, human-owned PR merge and code-first guidance remain intact.
  Root `docs/` files were not resurrected.

## Gate evidence

Final gate on `7a78d27a0` (same code/guidance as `f72771edd`; the latter changes only evidence
Markdown) passed:

- `pnpm check`: exit 0; 225 test files passed, 3241 passed, 3 skipped (3244 total).
- `pnpm gen:check`: exit 0; 805 generated files match (25 plugins).
- `pnpm validate:repo`: exit 0; 1805 files, 25 plugin packages, `AGENTS.md` 12923 bytes, no problems.
- `pnpm validate:composition`: exit 0.
- `pnpm validate:installer`: exit 0; `install.ps1` enables the setup on DSH 0.4.0-rc.1.

## Prior findings and closure

- Earlier spec findings (published module entries, redaction for every reviewer/fallback/repeat,
  Host-effective versus session-callable separation, 2,048-byte bound, and the no-reviewer scenario
  conflict with native `spawn` availability) remain closed; the last provider fallback was restricted
  to native Subagent in `ba25f4731`.
- Earlier lane 1 findings (registry exceptions, post-Save refresh, missing-form saved preference,
  volatile form fields, Subagent `spawn` availability, prompt-level limitation copy, and Subagent as
  a tool route rather than a fixed model) remain closed.
- The prior lane 2 docs/implementation provider mismatch remains closed; lane 2 was adapted to the
  code-first base and passed fresh review.
- The prior integration finding on the old tree (the GIF did not show an open reviewer list) is
  closed by the recaptured four-frame GIF on the merged UI tree: the Lane dropdown visibly offers
  Codex and Subagent with no Claude, while saved unavailable Claude with Codex fallback, the
  Codex-to-Subagent Save with `Reviewer preferences saved.`, refreshed Host-effective Subagent
  routing, and the tool-route/limits notes are visible. Metadata and SHA-256 match `gif-evidence.md`.
- The gate exposed an upstream test regression after `docs/` removal (observability test reading
  `docs/plugins.md`); `197bdb397` inlined the custom-signal example outside reviewer scope and the
  full gate then passed.

No new deferred blocking findings. Non-blocking limitations remain documented in the settings copy:
routing is prompt-level guidance, not technical enforcement; hard read-only isolation, pinning
Subagent to a fixed DeepSeek model, live rewriting of loaded skills and a new review engine are out
of scope.

Integration PASS ends review of the code/evidence tree. Recording this verdict and task checkboxes
does not invalidate it; PR finalization remains for the author and merge remains with the human
owner.
