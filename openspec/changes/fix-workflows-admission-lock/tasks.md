# Tasks

## 1. Hotfix implementation

- [ ] 1.1 Add a non-matching fast path to `tools/pre-execute` that skips admission, recovery wait, seeding, and history reads while recording trigger evaluations; verify with a regression test holding the admission lock during `Read`/ordinary tool calls.
- [ ] 1.2 Defer startup recovery/seed from unrelated tool calls while matching events and archive checks still await recovery; verify with a regression test where recovery is slow and an unmatched call proceeds.
- [ ] 1.3 Avoid Git spawn for non-merge shell commands in managed merge classification; verify with a test or probe showing ordinary commands skip branch lookup.
- [ ] 1.4 Throttle journal rotation/prune maintenance with in-memory size tracking while preserving caps and retention; verify `journal.test.ts` and a large-retention regression test pass.
- [ ] 1.5 Run scoped `plugin-workflows` tests and typecheck, then fix regressions until green.

## 2. Release and archive

- [ ] 2.1 Run the full gate `pnpm check` and `pnpm gen:check`, `pnpm validate:repo` on the integrated change, and commit the change artifacts and code.
- [ ] 2.2 Archive the change with OpenSpec, bump the patch version with `pnpm release:prepare`, and commit/push the release tree after validation.
