# Tasks

## 1. Make the profile trigger the sole managed Host rebuild path

- [x] 1.1 Reconcile the single-plugin `hmr` entry with empty module roots in `scripts/lib/dev-loop.ts`. Update the block and flow YAML cases in `scripts/test/dev-loop.test.ts` to verify that fresh and reused profiles have no linked Host watch root, unrelated entries survive, and setup mode still removes the owned override.
- [x] 1.2 Verify the existing unguarded behavior with the fake-CLI suite. A Client-only rebuild must write no trigger, and a Host rebuild with no reviews must append one LF-terminated standalone comment while preserving the previous patch content.

## 2. Defer and drain Host rebuilds

- [x] 2.1 Add checkout-scoped run detection to the runner. Cover all three review definitions, both live statuses, all four inactive statuses, `verify`, concurrent sessions, Windows path spelling, absent storage, temporary files, and unreadable records with temporary-directory tests.
- [x] 2.2 Integrate pending Host work with debounce, setup generation, and quiet polls. Use the fake runner to verify that two overlapping reviews hold several Host and mixed rebuilds, Client output advances during the hold, and ending the last review applies the latest Host output exactly once without another edit.
- [x] 2.3 Exercise failure and shutdown through the runner. Verify that failed generation cannot trigger a stale apply, unreadable review state can recover, a review appearing before fallback prevents restart, a clear fallback restarts only the owned child, and stopping with pending work produces no later trigger.
- [ ] 2.4 Update `docs/plugins.md` and `docs/contributing.md` to describe the delay and its logs. Verify both modes in a disposable checkout with a throwaway `DSH_HOME` and fixture builds prepared before review. Observe the Client swap, the original review run settling under the existing gate, and the new Host behavior appearing once after settlement. Keep the live dev host and Desktop profile untouched.
- [ ] 2.5 Run `pnpm exec vitest run scripts/test/dev-loop.test.ts` for the focused change. At handoff, outside live reviews, verify `pnpm check`, `pnpm gen:check`, `pnpm validate:repo`, and `openspec validate defer-dev-recomposition-for-live-reviews --strict` pass. Inspect the diff for LF and generated-file drift.

## Workflow follow-up

- Obtain the current spec-review PASS for the plan. As tasks are checked, run all due lane reviews and commit the required `reviews/<taskId>.json` PASS records.
- Obtain the current integration-review PASS and run `pnpm reviews:check --change defer-dev-recomposition-for-live-reviews`.
- Archive through the existing Workflows gate. Verify that the delta synced into `openspec/specs/dev-loop/spec.md` with the original three scenarios and the new deferral cases.
