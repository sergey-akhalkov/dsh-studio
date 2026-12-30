# Integration review

Status: **lane reviews PASS on `c88b65807243179d9c3e7cfc49d909e31fa3a0e6`; integration review
pending**. No merge, release, deployment, or PR was performed.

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
| Local root lifecycle tools, strict wait evidence, bounded output/events, cursor continuation | `session-tools.ts` | session-tools.test (10) | met |
| Local-only operation without Remote agents / no local fallback | `index.ts`, `session-tools.ts` | plugin.test, integration local-only test | met |
| Remote trust/revocation/address/workspace and forwarded delegation validation | `root-session-transport.ts`, `runtime.ts` | root-session-transport.test (13), integration pair tests | met |
| Remote spawn/prompt/wait/stop, childPolicy lifecycle, lineage, active depth chain | transport + integration tests | integration tests 13 | met |
| Owner-proof remote grant/policy changes, freshness, replay/restart/overflow, binding, unavailable authority | `root-session-transport.ts`, `api.ts`, `runtime.ts` | transport owner tests, api.test (19) | met |
| Schedule parser/guard/pre-step, retarget/restore, unload/reload, old new_once, delayed receipt/timeout | `automation-policy.ts` | automation-policy.test (11), real Schedule tests (lane-1 4 + integration 4) | met per-scenario |
| Full-lifecycle multi-session load (real Schedule grant before first model step, local/remote spawn, pending tool, new/new_once queued deliveries, retarget/restore, full Host Context restart, active grant loss, persisted suspension, fresh occurrences) | proposal/design | `root-session-tools-integration.test.ts` combined real-entry lifecycle test (both fresh Host Contexts, persisted Schedule/session/policy snapshots, new authority objects, cold pinned-session resume) | met |
| Board/lead/helper/native UI unchanged | real `NodeAdapter`/`WorkerSupervisor` over real DSH base AgentLoop/SessionStore/SessionData, real lead/board task/helper execution, real native routes plus existing suites | `root-session-tools-integration.test.ts`: real lead bind, create/assign/start task, real helper prompt/assistant/turn-end events, catalog/session/stream/session-ui forge+worktree+revisit/relations routes | met |
| No leader/quorum ordinary sessions with board refusal | `session-tools.ts`, `root-session-transport.ts`, real lead board tools | 3-node no-quorum test: lease loss, ordinary remote spawn/prompt/wait succeed, board mutation refused without board change | met |
| Owner proof expiry, proof-state persist failure, allowed workspace roots, access-change wait/stop | `root-session-transport.ts` | `root-session-transport.test.ts` (13 tests) | met |
| Setup default-enabled session-tools, Remote agents disabled, vendored output | `packages/setup/cordis.patch.yml`, package.json | `pnpm gen`, `gen:check`, `validate:repo` | met |

## Full gate (task 3.4)

Base gate run on `87828acb3` (full repository): `pnpm check` passed
(293 test files passed / 1 skipped; 3806 tests passed / 5 skipped), `pnpm gen:check` passed
(917 files), `pnpm validate:repo` passed (2201 files), `pnpm verify:changed` passed,
`git diff --exit-code` passed. DSH pin stayed `0.4.0-rc.1`.

Final tree `005ff297a` (code identical to `c88b65807`, plus review/task records): `pnpm check`
passed with 293 test files passed / 1 skipped (3812 tests passed / 5 skipped); `pnpm gen:check`
passed (917 generated files); `pnpm validate:repo` passed (2201 files); `pnpm verify:changed`
passed; `git diff --exit-code` passed; `FULL_GATE_PASS` printed. `dsh.json` stayed pinned to DSH
`0.4.0-rc.1`.

No live profile, `~/.dsh`, `~/.pg0`, or `~/.hindsight` data was touched.

## Integration review (task 3.5) and GIF (task 3.6)

Lane reviews are **PASS** on `c88b65807`: lane 1 (fresh read-only Codex `lane1-final4`, quota/B3/B5
closed, B7 combined lifecycle closed) and lane 2 (fresh read-only Codex `lane2-final4`, P1 1-3 and
all coverage/helper/restart blockers closed). Final independent integration review is pending on
this tree. GIF pass is not applicable: the change is Host-only with no visible Client UI behavior;
no visual artifact is presented as current. Task 3.6 is recorded here.

## PR (task 3.7)

Not opened: final independent integration review has not yet passed. No merge or release action
taken.
