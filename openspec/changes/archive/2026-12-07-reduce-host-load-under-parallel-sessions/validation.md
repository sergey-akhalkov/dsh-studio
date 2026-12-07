# Validation evidence

## Three suites after the build (4.1)

`pnpm exec vitest run packages/plugin-workflows/test/fs-change.test.ts packages/plugin-hindsight/test/export-scheduler.test.ts packages/plugin-hindsight/test/export-config.test.ts` after `pnpm build` and `pnpm gen`:

- 36 tests passed, 0 failed (2026-12-07).

## Typecheck

`tsc -p tsconfig.check.json --noEmit --incremental false` printed `TypeScript: No errors found`.

## Generation and repository checks

- `pnpm gen` wrote 855 files for 27 plugins, 12 defaults, 825 vendored files.
- `pnpm gen:check` reported `855 generated files match (27 plugin(s))`.
- `pnpm validate:repo` scanned 1936 files and found no problems.

## Review snapshot note

The task-review snapshot did not include the `@deepseek-ai/dsh-brand` workspace dependency, so its `gen:check` stopped before comparing files. The same `gen:check` passes in the working copy above. The `.dsh/workflows/drafts` directory is not part of the review snapshot by design; `measurement.md` in this change is the copy.
