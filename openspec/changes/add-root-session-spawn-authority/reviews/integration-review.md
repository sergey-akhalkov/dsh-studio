# Integration review

Status: **PASS on `d250efda272448fd35ed936dac4e1ba75d461ee7`** (merged with `origin/main`
`1044b4e38`). No merge into main, release, or deployment was performed; PR status is recorded
below.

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
| Unknown/idempotent reservation, post-create unknown, active quota live sync | `grant-authority.ts`, `session-tools.ts` | grant-authority.test, session-tools.test | met |
| Local root lifecycle tools, strict wait evidence, bounded output/events, cursor continuation | `session-tools.ts` | session-tools.test (11) | met |
| Local-only operation without Remote agents / no local fallback | `index.ts`, `session-tools.ts` | plugin.test, integration local-only test | met |
| Remote trust/revocation/address/workspace and forwarded delegation validation | `root-session-transport.ts`, `runtime.ts` | root-session-transport.test (13), integration pair tests | met |
| Remote spawn/prompt/wait/stop, childPolicy lifecycle, lineage, active depth chain | transport + integration tests | integration tests 13 | met |
| Owner-proof remote grant/policy changes, freshness, replay/restart/overflow, binding, unavailable authority | `root-session-transport.ts`, `api.ts`, `runtime.ts` | transport owner tests, api.test (19) | met |
| Schedule parser/guard/pre-step, retarget/restore, unload/reload, old new_once, delayed receipt/timeout | `automation-policy.ts` | automation-policy.test (13), real Schedule tests (lane-1 4 + integration 4) | met |
| Automation guard coverage fail-closed (partial install, permanent/transient wrapper loss, descriptor replacement, hidden slot state, unload/reload) | `automation-policy.ts`, `grant-authority.ts` | automation-policy.test (13), plugin.test, automation-schedule-integration.test (4), lane-1-final8 PASS | met |
| Full-lifecycle multi-session load (real Schedule grant before first model step, local/remote spawn, pending tool, new/new_once queued deliveries, retarget/restore, full Host Context restart, active grant loss, persisted suspension, fresh occurrences) | proposal/design | `root-session-tools-integration.test.ts` combined real-entry lifecycle test (both fresh Host Contexts, persisted Schedule/session/policy snapshots, new authority objects, cold pinned-session resume) | met |
| Board/lead/helper/native UI unchanged | real `NodeAdapter`/`WorkerSupervisor` over real DSH base AgentLoop/SessionStore/SessionData, real lead/board task/helper execution, real native routes plus existing suites | `root-session-tools-integration.test.ts`: real lead bind, create/assign/start task, real helper prompt/assistant/turn-end events, catalog/session/stream/session-ui forge+worktree+revisit/relations routes | met |
| No leader/quorum ordinary sessions with board refusal | `session-tools.ts`, `root-session-transport.ts`, real lead board tools | 3-node no-quorum test: lease loss, ordinary remote spawn/prompt/wait succeed, board mutation refused without board change | met |
| Owner proof expiry, proof-state persist failure, allowed workspace roots, access-change wait/stop | `root-session-transport.ts` | `root-session-transport.test.ts` (13 tests) | met |
| Remote catalog workspace filtering by caller grant on node-scoped and general list paths | `session-tools.ts` | `session-tools.test.ts` (11 tests, two-workspace remote target) | met |
| Setup default-enabled session-tools, Remote agents disabled, vendored output | `packages/setup/cordis.patch.yml`, package.json | `pnpm gen`, `gen:check`, `validate:repo` | met |

## Full gate (task 3.4)

Base gate run on `87828acb3` (full repository): `pnpm check` passed
(293 test files passed / 1 skipped; 3806 tests passed / 5 skipped), `pnpm gen:check` passed
(917 files), `pnpm validate:repo` passed (2201 files), `pnpm verify:changed` passed,
`git diff --exit-code` passed. DSH pin stayed `0.4.0-rc.1`.

Final tree `c1079b161` (plus review/task records): `pnpm check`
passed with 293 test files passed / 1 skipped (3815 tests passed / 5 skipped); `pnpm gen:check`
passed (917 generated files); `pnpm validate:repo` passed (2201 files); `pnpm verify:changed`
passed; `git diff --exit-code` passed; `FULL_GATE_PASS` printed. `dsh.json` stayed pinned to DSH
`0.4.0-rc.1`.

After `origin/main` advanced to `1044b4e38` (`release: v11.0.0-rc120` plus remote-agents workspace
expansion), the branch was merged with `origin/main` in `2a2d06f92`; versions were aligned to
`11.0.0-rc120`, generated output was refreshed, and the full gate was rerun on merge HEAD
`2a2d06f92`: `pnpm check` passed (294 files passed / 1 skipped; 3818 tests passed / 5 skipped),
`pnpm gen:check` 917, `pnpm validate:repo` 2203, `pnpm verify:changed`, `git diff --exit-code`,
`FULL_GATE_PASS`; DSH pin stayed `0.4.0-rc.1`.

No live profile, `~/.dsh`, `~/.pg0`, or `~/.hindsight` data was touched.

## Integration review (task 3.5) and GIF (task 3.6)

Lane reviews are **PASS** on `c1079b161`: lane 1 (fresh read-only Codex `lane1-final8`, quota/B3/B5,
B7, guard coverage, and remote catalog scope closed) and lane 2 (fresh read-only Codex
`lane2-final8`, P1 1-3 and all coverage/helper/restart blockers closed). Integration review history:
`integration-review` on `210467e7f` **FAIL** on guard coverage and remote catalog filtering; fixes
`43a5e2f83`, `e5722c7cf`, `c1079b161` closed those findings. Fresh independent read-only Codex
`integration-review-final` on `11bea0ff5`: **PASS**, 20 requirements / 55 scenarios covered with no
gap rows, targeted 8 files / 87 tests PASS, lane PASS records and full gate verified, setup/vendor
and DSH pin intact. GIF pass is not applicable: the change is Host-only with no visible Client UI
behavior; no visual artifact is presented as current. Task 3.6 is recorded here.

After merging `origin/main` and refreshing versions/generated outputs, fresh read-only Codex
`integration-review-merge` on `d250efda2`: **PASS**, 20 requirements / 55 scenarios preserved,
targeted 9 files / 90 tests PASS, all 58 manifests at `11.0.0-rc120`, no rc119 leftovers, 597
vendored files byte-identical, origin/main ancestor verified, clean tree.

## PR (task 3.7)

Opened https://github.com/sergey-akhalkov/dsh-studio/pull/93 at `f27721ba9` after merging
`origin/main` `1044b4e38` and confirming mergeability. `gh pr view 93 --json` reported
`mergeable: MERGEABLE` and `mergeStateStatus: CLEAN`; no merge, auto-merge, release, or deployment
was performed.
