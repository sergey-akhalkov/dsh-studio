# Integration review

Status: **not ready for PR** (lane reviews remain FAIL on integration coverage; see lane-1.md and
lane-2.md). No merge, release, deployment, or PR was performed.

## Seam pass (task 3.2)

The combined diff has no removable duplicate production mechanism without crossing a required
trust boundary:

- Schedule framing parsing exists in lane-1 `automation-policy.ts` and existing
  `automation-placement.ts`; they belong to separately enabled bundles with different failure
  contracts and no shared dependency, so they are intentionally kept separate.
- Target-side forwarded-grant validation in `root-session-transport.ts` mirrors lane-1 authority
  rules deliberately: it is the independent trust boundary for a paired Host and cannot call the
  caller Host's authority.
- Wait completion/event bounding has one path in `session-tools.ts`; remote bridge reuses it.
- Test-only Schedule harness duplication in `schedule-integration-harness.ts` avoids a cross-package
  test dependency; no production duplication was introduced.

No code was removed in the seam pass. Affected tests and generated outputs were refreshed.

## Conformance matrix (task 3.3)

| Requirement / scenario | Source | Tests / evidence | Status |
|---|---|---|---|
| Owner-issued grants, scope, quotas, expiry, revoke, restart fail-closed | `grant-authority.ts` | grant-authority.test (13), session-tools.test | met |
| Non-inheritance, finite depth/child-policy reduction, no depth-zero child | `grant-authority.ts`, `root-session-transport.ts` | grant-authority.test, root-session-transport.test | met |
| Unknown/idempotent reservation, post-create unknown, active quota live sync | `grant-authority.ts`, `session-tools.ts` | grant-authority.test, session-tools.test | met; final quota fix not yet re-reviewed |
| Local root lifecycle tools, strict wait evidence, bounded output/events, cursor continuation | `session-tools.ts` | session-tools.test (10) | met |
| Local-only operation without Remote agents / no local fallback | `index.ts`, `session-tools.ts` | plugin.test, integration local-only test | met |
| Remote trust/revocation/address/workspace and forwarded delegation validation | `root-session-transport.ts`, `runtime.ts` | root-session-transport.test (11), integration pair tests | met |
| Remote spawn/prompt/wait/stop, childPolicy lifecycle, lineage, active depth chain | transport + integration tests | integration tests 9 | met |
| Owner-proof remote grant/policy changes, freshness, replay/restart/overflow, binding, unavailable authority | `root-session-transport.ts`, `api.ts`, `runtime.ts` | transport owner tests, api.test (19) | met |
| Schedule parser/guard/pre-step, retarget/restore, unload/reload, old new_once, delayed receipt/timeout | `automation-policy.ts` | automation-policy.test (11), real Schedule tests (lane-1 4 + integration 4) | met per-scenario |
| Full-lifecycle multi-session load (combined Schedule grant, pending tool, retarget, unload/reload, Host restart, remote chain) | proposal/design | integration full-lifecycle + separate Schedule tests | **gap: not one combined scenario; B7 / 2.3 review blockers** |
| Board/lead/helper/native UI unchanged | no production rewrite in remote-agents board/read-model | existing board/lead/read-model suites pass in full gate; integration only compares boardState/leaderId | **partial evidence per reviewer** |
| Setup default-enabled session-tools, Remote agents disabled, vendored output | `packages/setup/cordis.patch.yml`, package.json | `pnpm gen`, `gen:check`, `validate:repo` | met |

## Full gate (task 3.4)

Base gate run on `87828acb3` (full repository): `pnpm check` passed
(293 test files passed / 1 skipped; 3806 tests passed / 5 skipped), `pnpm gen:check` passed
(917 files), `pnpm validate:repo` passed (2201 files), `pnpm verify:changed` passed,
`git diff --exit-code` passed. DSH pin stayed `0.4.0-rc.1`.

After the final quota fix `879b9f368`: `tsc -b packages/plugin-session-tools
packages/plugin-remote-agents`, `tsc -p tsconfig.check.json`, affected Vitest
(59 tests: lane-1 host suite + remote transport/integration), `node scripts/build.ts`, `pnpm gen`,
`pnpm gen:check`, and `pnpm validate:repo` passed. A full `pnpm check` was not repeated after this
last small delta; affected checks were rerun per repository policy.

No live profile, `~/.dsh`, `~/.pg0`, or `~/.hindsight` data was touched.

## Integration review (task 3.5) and GIF (task 3.6)

Independent lane reviews are not PASS; no final integration PASS is claimed and task 3.5 is not
ticked. GIF pass is not applicable: the change is Host-only with no visible Client UI behavior; no
visual artifact is presented as current. Task 3.6 is recorded here.

## PR (task 3.7)

Not opened: required lane/integration review gate has not passed. No merge or release action taken.
