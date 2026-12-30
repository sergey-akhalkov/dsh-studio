# Integration Review

- **Change**: `enforce-spec-review-admission`
- **Reviewed head**: `6849c760a1c00cb94489387f4745e7f265e54b3d` (code `e78d3f759`; lane-2/3
  delta reviews PASS; full gate on `e78d3f759`)
- **Reviewer**: fresh read-only `subagent_codex` session `integration-reviewer-admission-3`;
  implementation author `lead`; prior rounds `integration-reviewer-admission` (on `44f277355`) and
  `integration-reviewer-admission-2` (on `2bbdbe112`)
- **Verdict**: **GAP** — any visual PASS/PR is blocked on required live/GIF evidence; all
  functional and documentary findings from the prior integration rounds are closed.

## Functional closure

- Persisted explicit `unavailable`/`draft`/`cancelled` overlays are stored in the plugin-private
  overlay JSON store, restored into a fresh gate after reload, take priority over a historical
  replayed `reviewing` attempt, and clear only for the affected session/workspace/change on
  retry/PASS/archive/reset. Regression tests cover A → B → A replay, repeated rebuild, two-session
  isolation and cancel-before-reload with an open reviewer call (`review-gate.test.ts`).
- The Host archive callback passes the canonical workspace; `ReviewGate.archiveChange` clears
  bindings/overlays only for that workspace + change, preserving a same-named change in another
  workspace and its managed-edit guard (`archives one workspace change without clearing a
  same-named change in another workspace`).
- Session-less panel reads require a canonical workspace matching a live Host session; they expose
  canonical admission plus separate Host availability without an overlay, and refuse unknown
  workspaces (`change-list.test.ts`).
- Integration currentness excludes `reviews/**` and change-directory delivery evidence outside plan
  inputs, covering committed and untracked evidence (`life-line.test.ts`).
- The repository's own `reviews/spec-review.md` uses the portable single bare-SHA `Reviewed Commit`
  + `Session` field format; the shipped parser accepts it and `readCanonicalAdmission` returns
  `pass` (`review-admission.test.ts`); delivery guidance documents the format within 11264 bytes
  (11259).
- Lane-1/2/3 records include their post-PASS delta reviews; `3.5`, `4.1`, `4.2` and `4.4` are
  ticked with their commits/checks. Full gate evidence is in `reviews/gate.md` (on `e78d3f759`:
  290 passed / 1 skipped test files, 3829 passed / 5 skipped tests, `gen:check` 902 files,
  `validate:repo`, `validate:composition`, `dogfood`).

## Blocking gap — visual/GIF acceptance

- `reviews/ui/comparison.md` records that live inspection could not mount the OpenSpec client in
  the isolated dev host, so there are no final-tree state captures, no sanitized final-tree GIF,
  and no rendered verification of the approved E states (including `ready` vs `applying`,
  FINDINGS, unavailable/draft, cancel/return, narrow layout). Static code/test references and the
  blocked live attempt are recorded honestly but do not replace required rendered/interaction
  evidence.
- Therefore tasks `4.3` (final rendered/interaction evidence), `4.5` (integration PASS),
  `4.6` (GIF/UX audit) and `4.7` (PR) remain open; **no PR was opened**. Visual PASS is not
  claimed. Resolving this requires a working live dev host with the OpenSpec client mounted,
  capturing every approved E state plus narrow layout and a sanitized final-tree GIF, then
  repeating the integration review on the same final tree.

## Scope and limits

The reviewer performed static source/diff review and read-only checks; it did not run Vitest,
installation, build or servers, and did not produce visual evidence. A code, merge, base or
comparison-evidence change invalidates this review and requires a fresh integration review.
