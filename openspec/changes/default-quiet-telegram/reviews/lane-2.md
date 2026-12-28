# Lane 2 review — working-principles artifact rule

- Reviewer: `lane2-reviewer`, fresh read-only subagent session (not the author)
- Reviewed commit: `03b8b0587` (parent `baa361ac4`, lane 1 excluded)
- Verdict: PASS
- Date: 2026-12-28

## Evidence

- The commit changes only `packages/plugin-working-principles/assets/working-principles/contract.md`
  (+1 line) and `packages/plugin-working-principles/test/prompt.test.ts` (+6 lines).
- The added line is conditional on `telegram_send_file` availability and tells the agent to send
  finished HTML reports, GIFs, screenshots, and other user-facing files to the user's Telegram topic
  before ending the turn.
- `prompt.test.ts` asserts the new rule; the old contract lacks the asserted substrings, so the new
  test fails on revert (verified directly against `git show baa361ac4`).
- Budgets after the edit: asset 1076 UTF-8 bytes (limit 1200), registered section with footer 1214
  bytes (limit 1600).
- `DSH_SKIP_UPDATE=1 pnpm exec vitest run packages/plugin-working-principles/test`: 3 files, 16 tests
  passed.

Non-blocking notes: the test does not explicitly assert the "other user-facing files" phrase or the
"When ... is available" condition, and the RED step was verified from the old commit rather than a
separate RED commit. The review was scoped to lane 2; the full repository gate is a final-group
concern.

## Final merged review — PASS at `0b33b128c` (HEAD `3063934fe`)

After merging origin/main (which added the code-first contract rule and test), the contract keeps
main's line verbatim and adds the shortened artifact rule: `With telegram_send_file, send finished
HTML reports, GIFs, screenshots, and other user files to Telegram before ending the turn.` The asset
is 1197 UTF-8 bytes (limit 1200) and the registered section with footer is 1335 bytes (limit 1600);
the vendored copy matches byte-for-byte; the adapted prompt test fails on the old branch contract and
the working-principles suite passes 3 files / 17 tests. Non-blocking notes: the test does not
explicitly assert the `With` condition or "other user files"; the full gate was run by the lead.
