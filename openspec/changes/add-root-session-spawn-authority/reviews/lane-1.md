# Lane 1 review record

Scope: tasks 1.1-1.4 (`packages/plugin-session-tools`, local authority, tools, Schedule guard,
README, tests). Reviewer backend: fresh read-only Codex sessions (no file edits, no network).
Redaction: source/tests/docs only; no credentials, tokens, private keys, PSKs, cookies, or session
dumps were transmitted.

## Rounds

- `lane1-review` on `41664f788a10d79bd9093d8b6dd7fd4a283909fa`: **FAIL**. Blockers: automation child
  policy could exceed parent TTL; guard loss left automation grants active; batch/stale approval and
  cancel races; receipt deadline did not bound async reads; actual session preset not checked;
  post-create error released quota; idle children bypassed active quota; session id namespace
  lacked caller/host identity; finite limits optional; wait output not bounded; retry overwrote
  baseline. Fixed in `54f1ebf5bda03273bb15daf2cbe3e25caa4d9204`.
- `lane1-rereview` on `54f1ebf5bda03273bb15daf2cbe3e25caa4d9204`: **FAIL**. Remaining: B1 stale
  batch attach, B2 remote unknown quota rollback, B3 completion vs active count, B4 Host namespace
  for Automation, B5 full serialized event budget, B6 wait cursor vs completion baseline, B7
  combined full-lifecycle coverage. Fixed B1-B6 in `6edfb36ce49e0b54b9a2a963ef46bc04154ac2c1`.
- `lane1-rereview-2` on `6edfb36ce49e0b54b9a2a963ef46bc04154ac2c1`: **FAIL**. Closed B1, B2, B4,
  B6; remaining B3 (completion race), B5 (empty values/keys/containers bypassed budget), B7
  (combined lifecycle).
- `lane1-final` on `cc61d9329` (on `6edfb36ce`): **FAIL**. B3 original completion race closed and
  B5 full JSON budget closed; new regression found (deleted child sessions permanently occupied
  active quota). B7 still open: combined scenario lacks real Schedule-issued grant, new/new_once
  with retarget/restore/queued deliveries, pending tool work, full Host restart, and other-listener/
  receipt checks in one lifecycle.
- Quota regression fixed in `879b9f368c9b79efd0180d814f0400a2a07268f2` (live child slot sync,
  versions prevent stale sync overwriting concurrent completions; deleted-session release test).
  Affected tests: 59 passed (`packages/plugin-session-tools/test/host`,
  `root-session-transport.test.ts`, `root-session-tools-integration.test.ts`). This commit has not
  yet received a fresh PASS review.

## Verdict

**FAIL / open.** All functional P1 code findings were fixed and regression-tested; task 1.5 remains
blocked on B7 (mandatory combined full-lifecycle scenario) and a fresh read-only review of the
final quota fix. Task 1.5 is intentionally not ticked.
