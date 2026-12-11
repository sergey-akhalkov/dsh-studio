# Issues

Deferred findings and known limits of this change. None of these blocks the change.

- **Another carrier can still reload the Host.** A profile carrier that delivers the single-plugin
  `hmr` module watch applies Host changes outside the runner's trigger guard. The change closes the
  watch root in the profile the runner owns, but an installed CLI that honors a different watch
  source is outside the runner's control. Verify on the installing carrier before promising a
  reload-free session there.

- **A second review filter is not evidence.** The runner reads `.dsh/workflows/runs/*.json` only as a
  scheduling signal. A run may be `running` while its process is already gone, and the reverse is
  possible during recovery. Neither state is used as approval evidence.

- **The existing trigger history stays.** This change bounds future growth of the `# dev rebuild`
  comments; it does not rewrite the comments an older runner already appended to a development
  profile. Cleanup is a separate, harmless one-off edit of the development profile patch.

## P1 observations from the whole-spec PASS

`PASS` with these open items does not block the plan; each is handled during implementation.

- **The run filter misses the `change-intake` spec review.** `packages/plugin-openspec/assets/workflows/change-intake.json`
  runs a `spec-review` step while its run keeps `definition.id: change-intake`, so a filter on the
  three review definition ids lets a recomposition proceed during that review. Cover the
  `change-intake` review step (and its `approval` step) in 2.1.
- **Two task groups edit one test file without a stated order.** Groups 1 and 2 both extend
  `scripts/test/dev-loop.test.ts` and the fake-CLI stand. State in `tasks.md` that the groups run in
  order, or name the owned files in the group headings.
- **No `Risk posture` for reading another process's run files.** The runner reads
  `.dsh/workflows/runs` to decide whether a host restart is allowed. Record the trust model for the
  writers of those records and the accepted P1 budget when the plan is next revised.
