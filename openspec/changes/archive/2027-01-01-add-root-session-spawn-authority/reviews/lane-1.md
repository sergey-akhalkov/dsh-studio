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
- `lane1-final2` on `9197817ee69506cc5942547bbc0817edf66852e1`: **FAIL**. Quota regression, B3 and
  B5 confirmed closed; B7 still lacked a true full Host restart and active pre-restart grants.
- `lane1-final3` on `a06b5775ea6ba2c23c3934b296fe21b1fdba0e30`: **PASS**. B7 closed by a single
  combined real-entry lifecycle test that disposes both Host Contexts and restarts them from
  persisted state, verifies active owner/child/automation grants before restart disappear, keeps
  suspended policies, preserves ordinary input/listener/receipts, exercises new/new_once queued
  deliveries, retarget/restore, pending tool work and fresh occurrences, and restores the pinned
  session history. Commands: lane-1 host suite 39/39 PASS; combined lifecycle test PASS.
- `lane1-final4` on `c88b65807243179d9c3e7cfc49d909e31fa3a0e6`: **PASS**. Fresh read-only Codex
  confirmation on the final tree; lane-1 production code and combined B7 test unchanged from
  `a06b5775e`, lane-1 host suite 39/39 PASS and combined lifecycle PASS, no blockers.
- Integration review on `210467e7f`: **FAIL** on guard coverage fail-closed (partial install /
  wrapper loss) and remote catalog workspace scope. Fixed in
  `43a5e2f83910e9965d18381dfb3beac1c6886512`, `e5722c7cf1d3f19b2d0a57c20d30efd572bf63b6`, and
  `c1079b1617439cae1115c99c307065a913564a0f`.
- `lane1-final5` on `43a5e2f83`: **FAIL** (transient wrapper replacement restored before checking
  bypassed coverage); `lane1-final6` on `e5722c7cf`: **FAIL** (`Object.defineProperty` could
  replace the configurable accessor); `lane1-final8` on `c1079b161`: **PASS** with non-configurable
  accessors, module-private WeakMap slots, immediate setter loss, and tests for partial install,
  permanent/transient assignment loss, descriptor replacement refusal, and exposed-slot absence.
  Remote catalog filtering by `grant.allowedWorkspaceIds` verified on both list paths. Lane-1 host
  suite 42/42 PASS; combined real-entry lifecycle PASS; quota/B3/B5/B7 remain closed.

## Verdict

**PASS.** Tasks 1.1-1.4 and task 1.5 are satisfied on `c1079b161`; all blocking findings including
guard coverage and remote catalog scope are closed.
