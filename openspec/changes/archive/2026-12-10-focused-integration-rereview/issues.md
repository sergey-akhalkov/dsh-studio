# Issues

P1 observations from the current whole-spec `PASS`. They do not block the plan; each is handled
during implementation or filed as follow-up work.

- **A focused round with only an open P1 has no settling outcome.** The focused integration contract
  requires a `PASS` to carry zero findings; the shared rubric says only an open P0 blocks a round.
  A prior `PASS` carrying one P1 observation plus a later edit therefore cannot settle cleanly:
  `PASS` is rejected as invalid and `FINDINGS` blocks on a P1. Decide during 1.3 either that a
  focused integration `PASS` may record open prior P1 observations, or that a remaining open P1
  routes the round to a full integration review. Verify the chosen rule with a P1-only round.

- **Git can report a binary change without a patch while both truncation flags are false.** The
  design treats `pathsTruncated` and `patchTruncated` as proof of completeness; `git diff` without
  `--binary` returns `Binary files … differ`, which fits every bound while omitting the change.
  Select a full integration review when Git marks a binary change, and cover a changed PNG in 1.2.

- **The diff bounds are off by one at the exact limit.** `boundedChanges` counts the trailing
  newline as an extra empty line, so a patch of exactly 400 lines or exactly 32 KiB reports
  `patchTruncated: true`; its `trimEnd()` also drops significant trailing whitespace from the last
  line. Check the integration completeness against the real line and byte counts, and cover both
  exact limits, both overflows, and trailing whitespace in 1.2.

- **The missing-tree tests do not cover the live-worktree fallback.** When snapshot creation fails,
  the engine can pass a valid `tree` together with `liveCwd` and no `reviewCwd`; `changesSince` can
  still build a short diff. Add that input to the 1.2 table and assert the full integration prompt.

- **No `Risk posture` section for sending a patch to the provider.** The focused prompt now sends
  the patch, including removed lines that no longer exist in the snapshot, to the configured
  reviewer provider. Record the deployment model, the provider trust boundary, the acceptable
  patch content, and the disclosure and data-loss criteria in `design.md` when the plan is next
  revised for another reason.
