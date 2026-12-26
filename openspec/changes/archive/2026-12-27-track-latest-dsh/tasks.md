## 1. Latest-compatible selection

- [x] 1.1 Share the newest stable/rc DSH selector and registry lookup between CI, CLI fallback, validators, and the updater.
- [x] 1.2 Accept an open `engines.dsh` floor in repository validation and the Host dependency evaluator.
- [x] 1.3 Resolve the CLI fallback from the registry only when no override or installed CLI exists, with clear failures and tests.

## 2. Automatic baseline sync

- [x] 2.1 Add `scripts/update-dsh.ts` to rewrite DSH/Cordis/Node pins, the open floor, installer range, and inventory, then install, build, and regenerate.
- [x] 2.2 Run the sync from the default dev/build/typecheck/test hooks and expose `pnpm dsh:update`; skip hooks in CI, preserve offline pinned builds with a warning, and keep explicit sync strict.
- [x] 2.3 Add fixture and selection tests covering idempotence, companion ranges, and latest stable/rc choice.

## 3. DSH baseline and documentation

- [x] 3.1 Refresh the baseline and adapt the four plugin API surfaces and loop-guard test harness to DSH 0.3.
- [x] 3.2 Update the dev-loop and portable-setup specs and repository documentation for open-floor latest tracking.
- [x] 3.3 Run typecheck, build, generation drift, repository validation, and the affected test suites; record remaining unrelated failures.

Verification: typecheck, build, `gen:check`, `validate:repo`, `openspec validate track-latest-dsh --strict`,
`validate:composition` on `0.3.0-rc.5`, and `validate:installer` on `0.3.0-rc.5` passed. The affected
suites passed 62 files / 1,307 tests, followed by 15 re-run files / 331 tests after the final DSH
channel test was added. The only excluded test was the environment-dependent
`plugin-observability/test/signal-map.test.ts` answer-page check, which also fails on unmodified `main`
because the live Desktop profile lacks the `answer-me-with-html` bundle. A full-suite run was stopped
after the serial integration tests exceeded the verification window; its one code-related failure was
the DSH dependency test fixed in this change.
