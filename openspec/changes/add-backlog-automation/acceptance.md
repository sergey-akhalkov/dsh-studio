# Backlog automation — acceptance evidence

This record collects the local, credential-free verification for `add-backlog-automation`.
Live GitHub App credentials, the Desktop profile, and the owner's `~/.dsh` are never used.

## 14.2 assignment-aware review status

- `assignmentReviewStatus` in `review-status.ts` binds the actual dispatch worktree,
  starting revision, whole-spec/section/individual-task/integration kind, resolved section
  key and heading ordinal, assigned checked ids, recorded run id, reviewed inputs digest,
  and the complete current checked set. It is read-only, writes no evidence/gates/settings,
  and returns `current-pass`, `current-findings`, `current-error`, `pending`, `missing`, or
  `stale`.
- `workflowsReviewStatus.assignmentStatus` wires the service in `index.ts`.
- `review-status.test.ts` covers current PASS, repeated reads without writes, wrong
  worktree, wrong starting revision, another assigned id, another run, a grown checked set,
  FINDINGS/ERROR, and whole-spec/changed-input/task checks.

## Local integration evidence

- `pnpm exec vitest run packages/plugin-backlog/test packages/plugin-session-retro/test scripts/test/accept-retro-tool.test.ts`
  — 38 files, 870 tests passed (isolated temp checkouts, fake GitHub command/API boundaries,
  persistent issue sessions, monitor transitions/recovery, proposal/implementation archive,
  release preparation/recovery, board, discovery, retro publisher tool without repository-local
  script).
- `pnpm exec vitest run packages/plugin-workflows/test/acceptance.test.ts` — 2 local
  acceptance tests passed (two lanes, whole-spec review, required integration review, PASS,
  aborted refused close).
- `packages/plugin-workflows/test/{review,review-snapshot,review-status,tasks,automation-receipt,archive-authorization,gates,owned-gates}.test.ts`
  cover section evidence, receipt A/A acceptance / A/B refusal, revoked approval, archive
  authorization refusals and parser exemptions (narrow targeted run 22 passed after the
  S7 changes; baseline broader run had one unrelated `host-wiring.test.ts` timeout).
- `pnpm gen:check` — generated files match across 29 plugins (the earlier count of 964 was stale;
  the pinned rerun below records the current count and revision); `pnpm validate:repo` — no
  problems; `pnpm validate:composition` — setup composes on DSH 0.2.2-rc.2;
  `pnpm validate:installer` — install.ps1 enables setup on DSH 0.2.2-rc.2.
- `openspec validate add-backlog-automation --strict` — exit 0 with no errors or warnings after the R3
  backlog-spec repair (45 long-requirement warnings before, 0 after); reconfirmed on 2026-12-24 against
  the artifact repair base `316f47db7aa3264f5e2609dca1704af0cb51c9e6`.

## Pinned integrated-revision verification (earlier docs-lane revision f480152 — historical only)

Revision: `f4801522e602d241b84812caeb5764828b7949e4` (branch `lead/fix-docs`, based on `main`
`71df21b53`; clean tracked tree). This is historical evidence only; it does not bind the final
integrated revision after the repair lanes, and final acceptance on the current integrated SHA has not
been performed. All commands below were run on this historical revision:

- `pnpm gen:check` — exit 0: `gen:check: 1066 generated files match (29 plugin(s))`.
- `pnpm validate:repo` — exit 0: 2560 files scanned, 29 plugin packages, AGENTS.md 16000 bytes
  (budget 16000), no problems.
- `pnpm validate:composition` — exit 0: setup bundle composes on DSH 0.2.2-rc.2 (all checks ok).
- `pnpm validate:installer` — exit 0: install.ps1 enables the setup on DSH 0.2.2-rc.2 (all
  installer checks ok).
- `git diff --exit-code` — exit 0: no tracked working-tree changes after the checks.
- Supporting checks on the same revision: `pnpm typecheck` — exit 0, no errors;
  `pnpm exec vitest run packages/plugin-backlog/test/skills.test.ts` — 9/9 passed;
  `pnpm exec vitest run packages/plugin-backlog/test/release-docs.test.ts
  packages/plugin-backlog/test/tokenomics-skill.test.ts` — 9/9 passed; `biome check` on touched
  files — exit 0.

If final integration adds commits on top of `f480152` (for example merging sibling fix lanes),
repeat the four validators and `git diff --exit-code` on that single integrated HEAD and record
its SHA here before lifting the activation hold.

## Isolated acceptance matrix round (2026-12-15, credential-free)

Command: `node scripts/manual/accept-backlog-round.mjs` (with `DSH_ACCEPT_KEEP=1` only to
print the throwaway root; the throwaway root was removed afterwards).

The harness created a throwaway fixture OpenSpec Git repository (origin + main clone +
dedicated automation clone) and a throwaway `DSH_HOME`, redirected `TEMP`/`TMP`/`TMPDIR`
there, hashed the owner main worktree before and after, and ran the component suites with
the fake GitHub command/API/session boundaries. Observed exit codes:

- idle setup row disabled (`packages/setup/defaults.yml` and generated `cordis.patch.yml`):
  PASS, exit 0.
- `packages/plugin-backlog/test`, `packages/plugin-session-retro/test`,
  `scripts/test/accept-retro-tool.test.ts`: PASS, exit 0, 884 tests passed.
- `packages/plugin-workflows/test/{acceptance,automation-receipt,archive-authorization,review-status,tasks}.test.ts`:
  PASS, exit 0, 106 tests passed.
- `pnpm gen:check`: PASS, exit 0; `scripts/validate-repo.ts`: PASS, exit 0;
  `scripts/validate-composition.ts`: PASS, exit 0.
- owner main worktree hash before/after:
  `02dd701f0eecc2ada9fb1900af2ca85384fa109da2773193ef6dfee732a4afbb` unchanged, exit 0.

Manual shipped retro harness first attempt with the installed CLI failed: exit 1. Root
cause was environment-only: `dsh --version` reports `0.3.0-rc.1`, outside `dsh.json`
`enginesDsh` (`>=0.2.2-rc.2 <0.3.0`); its fixture provider crashes in the 0.3
`createStoredSession` API before the skill checks, and the dependent "another window
positions file" check then saw only `progress.json`. No product defect was found in the
retro publisher or positions store. The harness now has an explicit
`DSH_ACCEPT_SKIP_LIVE_HOST=1` option that records the seven live-Host checks as skipped
(never silently passed) and uses a sentinel sibling positions file to verify the untouched
window behavior independently.

The skip re-run (`DSH_ACCEPT_SKIP_LIVE_HOST=1`) also passed, exit 0 with the seven live
Host checks marked skipped.

Then the live Host was retried with the supported pinned CLI through a throwaway wrapper
on `DSH_CLI` (`pnpm dlx @deepseek-ai/dsh@0.2.2-rc.2 --version` → `0.2.2-rc.2`):
`node scripts/manual/accept-session-retro.mjs` — **exit 0**, `"result": "PASS"`,
`"dshVersion": "0.2.2-rc.2"`, no skipped or failed checks. The real throwaway Host booted
the profile, exposed the installed skill/evidence tool, read the persisted owner turn
through `sessionQuery`, stored positions privately, made no GitHub call during boot, and
then all nine weekly windows, contaminated-plan refusal, bundled-tool-only publisher,
interrupted replays, quiet close/reopen and public capture checks passed. This completes
the retro/publisher exercise for 10.4; discovery jobs remain covered by the isolated
matrix suites below.

Honest boundary: this matrix runs the shipped suites under a throwaway repository and
`DSH_HOME`; it does not yet drive one single-process scenario through every combined step
of 10.3 (especially two proposal PRs plus full monitor/H1/H2/release closure in one
fixture), 10.5 concurrent monitor+nightly on one shared fixture, or 10.6's
integrated #55/migration round in that one fixture. Those tasks remain unchecked for the
lead.

## Remaining for lead before lifting the activation hold

Final acceptance on the current integrated SHA has not been performed. The historical `f480152`
verification and the isolated component/matrix runs above are not final acceptance.

- 10.1 and 10.2: run the full `pnpm check` on the final pinned integrated revision (with the configured
  worker pool), record that revision SHA, then run `pnpm gen:check`, `pnpm validate:repo`,
  `pnpm validate:composition`, `pnpm validate:installer`, and `git diff --exit-code` on that exact SHA.
  The change's strict validation currently exits 0 without warnings after the R3 repair.
- 10.3: one single isolated end-to-end acceptance round with a throwaway OpenSpec repository,
  dedicated automation checkout, throwaway `DSH_HOME`, and a GitHub App test boundary exercising the
  complete path (idle installation, bootstrap, schedules, parallel issue sessions,
  exploration/proposal/discussion/merge/apply/implementation/H1/integration/H2/merge/labels/board/
  release-only closure, owner main tree untouched).
- 10.5: concurrent monitor and nightly ticks in that environment (grouped issues, direct apply,
  nightly-only eligibility, deferrals, > legacy caps, durable sessions, recovery, second tick
  reporting existing PR without another worker).
- 10.6: integrated #55 and migration regressions in that same environment and record results plus
  deployment prerequisites before lifting the activation hold.
