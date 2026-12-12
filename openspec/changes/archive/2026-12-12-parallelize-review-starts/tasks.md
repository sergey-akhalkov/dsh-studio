# Tasks

## 1. Batch start — `packages/plugin-workflows/src/host/tools.ts`, `packages/plugin-workflows/src/host/index.ts`

- [x] 1.1 Add the optional `all` boolean to the `workflows` tool schema's `start` action and refuse
      `all: true` combined with `definitionId`, `change`, `task`, or `section` with the documented
      message; verify `tools.test.ts` covers the accepted and the refused shapes and that the
      per-unit form still starts exactly one run.
- [x] 1.2 Select the due units with the helpers the close and the panel already use, then invoke the
      existing explicit-start path once per unit before awaiting any of them (`Promise.allSettled`),
      skipping a unit that is live or covered; verify a host-wiring test with the fake reviewer seam
      where the first unit's activation is held on a barrier released by the second start — a
      sequential loop times out, both start invocations are recorded before the first activation
      resolves, and no unit starts twice.
- [x] 1.3 Apply the tool's existing start gates per selected unit — a definition that refuses a model
      start and a high-risk definition are reported refused without asking and without starting —
      and verify `tools.test.ts` covers both batch cases plus the unchanged per-unit form.
- [x] 1.4 Render the bounded report (counts line, at most 12 unit lines of at most 200 characters,
      remainder line) and turn one unit's failure into its own refusal line; verify the report cases
      in `tools.test.ts` and that a single failing unit leaves the other units running.

## 2. Documentation and verification — `docs/workflows.md`

- [x] 2.1 Document the batch form in the model tool paragraph of `docs/workflows.md`: selection, the
      concurrency guarantee, the report bound, and the unchanged `reviewAutostart` default; verify no
      page still implies one `definitionId` per call is the only form.
- [x] 2.2 Run `pnpm exec vitest run packages/plugin-workflows`, the package typecheck, and
      `pnpm exec biome check --write` on the touched files; verify green.
- [x] 2.3 Run `pnpm check` and `git diff --exit-code`; verify the gate is green or every failure is
      triaged as a flake or an owned defect.

## Workflow follow-up

- Section 1 is the code lane and section 2 documents and verifies it; no serial tail, no generated
  file, and no plugin configuration change, so `pnpm gen` and the vendored tree stay untouched.
- Sync the delta into `openspec/specs/workflows/spec.md` and archive after the reviews; run
  `pnpm reviews:check --change parallelize-review-starts` before archiving.
- Keep `reviewAutostart` and the panel out of this change; the always-on parallel-work principle is
  a separate change with its own budget.
- Release only when the owner asks; batch the release with the other verified changes.
