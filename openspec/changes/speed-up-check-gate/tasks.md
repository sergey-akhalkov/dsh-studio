# Tasks

## 1. Stabilize the gate at four workers

- [ ] 1.1 Reproduce the two recorded `host-wiring.test.ts` failures, `suppresses a new run when open runs reach maxRuns` and `starts a review at the run limit and still suppresses a non-review run`. Run the file with `review-host.test.ts`, `review-snapshot.test.ts`, and `lane-gate.test.ts` in one Vitest invocation with `VITEST_MAX_WORKERS` unset and `--retry=0`. Record the failing assertion or wait condition for each reproduced flake.
- [ ] 1.2 Fix the demonstrated timing dependencies in the affected tests. Verify three consecutive passes of the same four-file invocation with retries disabled, preserving the admission and suppression assertions, the configured worker cap, and global timeouts.
- [ ] 1.3 Update `docs/releasing.md`, `docs/contributing.md`, and the gate guidance in `AGENTS.md`. Verify the active instructions call for the configured pool and direct a timing failure back to its suite. Run `pnpm exec biome check --write` on the edited documents and leave archived run records intact.

## 2. Reuse Git templates in the dominant suites

- [ ] 2.1 Measure `packages/plugin-worktrees/test/routes.test.ts` with `pnpm test:runtime <file>` before editing. Inspect the other dominant fixture builders, including worktrees `pane`, `acceptance`, `overview`, and `diff`, workflows `review-host` and `review-snapshot`, and `scripts/test/reviews-check.test.ts`. Record which builders repeat setup per case, their starting Git state, and a baseline for each suite selected for conversion.
- [ ] 2.2 Convert the routes builder and the other identified repeated builders to isolated copies of a cached base. Reuse the existing `git.test.ts` and `host-wiring.test.ts` patterns. Verify initialization runs once per fixture shape per suite or worker, each case creates its own linked worktrees, and existing named cases still pass, including alternate-branch and unborn-HEAD cases where applicable.
- [ ] 2.3 Add a focused isolation check that changes a tracked file, branch, and worktree in one copy and checks the sibling and template. Run every converted suite and repeat its baseline command under comparable load. Record case counts, before-and-after seconds, and budget results in the measured-baseline section of `docs/contributing.md`. Run `pnpm exec biome check --write` on that document.

## 3. Separate local validation from the standalone validators

- [ ] 3.1 Set `package.json`'s `validate` script to `pnpm check && pnpm gen:check && pnpm validate:repo`. Verify the manifest still defines the original `check` sequence and both standalone validator commands. Check that `.github/workflows/validate.yml` and `.github/workflows/release.yml` invoke both validators for every Windows matrix entry.
- [ ] 3.2 Update the command references and release examples in `README.md`, `AGENTS.md`, `docs/contributing.md`, and `docs/releasing.md`. Verify each local release sequence explicitly runs both standalone validators and remove the current claim that `pnpm validate` includes the installer. Run `pnpm exec biome check --write` on the edited files.

## 4. Enable incremental typechecking

- [ ] 4.1 Enable `incremental` in `tsconfig.check.json` with `.tmp/tsconfig.check.tsbuildinfo` as its dedicated cache. Verify `pnpm typecheck` passes once from a cold cache and again with the cache present. Record both wall times, confirm the cache is ignored, and check that the existing input patterns and `noEmit` setting are intact.
- [ ] 4.2 In a throwaway checkout with a warm cache, introduce a type error in an included test or script. Verify `pnpm typecheck` reports it and passes again after correction. Document the cold and warm timings in `docs/contributing.md` and run `pnpm exec biome check --write` on the document.

## 5. Fix installer fixture port publication

- [ ] 5.1 Change `serveFixtures` in `scripts/validate-installer.ts` to publish the closed port file by same-directory rename in the listening child. Validate the port before constructing the origin. Verify timeout and invalid-port paths stop the child and report startup failure within the existing wait bound.
- [ ] 5.2 Add a focused regression check around the handoff. Delay publication after writing a partial value to the temporary file, verify the final path stays absent, then publish the complete port and fetch a fixture from that exact loopback origin. Check that empty, nondecimal, zero, and out-of-range final values cannot produce an installer URL.

## 6. Run integration checks

- [ ] 6.1 On Windows, run `pnpm validate` once with `VITEST_MAX_WORKERS` unset. Verify typecheck, lint, build, the full discovered test suite, generation drift, and repository validation all pass. Record wall time, file and case counts, and host load. Confirm the command log contains neither standalone validator.
- [ ] 6.2 Run `pnpm validate:composition` and `pnpm validate:installer` explicitly on Windows. Verify both exit zero and the installer reports a pass for `a served archive and a registry spec are retained and reinstalled` on its throwaway profile.
