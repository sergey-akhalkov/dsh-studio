# Lane 2 Review

- **Change**: `rework-hindsight-cluster-memory`
- **Lane**: 2 — Hindsight cluster memory runtime, backup/restore and Settings
- **Tasks covered**: 2.1–2.15
- **Reviewer/session**: `lane-2-reviewer-hindsight-15` (fresh read-only `subagent_codex`)
- **Reviewed commit**: `46f1b3380`
- **Base**: `3e6c2fa89`
- **Verdict**: PASS

## Scope and evidence

The final fresh reviewer inspected tasks 2.1–2.15 in `tasks.md`, the complete Lane 2
diff from `3e6c2fa89` to `46f1b3380`, `proposal.md`, `design.md`, the Hindsight delta
spec, `design/approved/index.html` and its captures, the Host controller, runtime
manager, supervisor, gateway, backup/restore/activation, Settings workflow/routes and
Client store/views, plus the touched Lane 1 contracts in `packages/plugin-remote-agents`
(owner approval broker, plugin settings/service). The reviewer also independently ran
57 tests across 7 files, including Host, bootstrap, settings journey and the Remote
Agents contract tests; all passed, and `git diff --check` was clean.

Author verification at `46f1b3380`: `node scripts/build.ts` passed,
`pnpm exec tsc -p tsconfig.check.json --noEmit` passed, Biome had no errors, and the
full `packages/plugin-hindsight/test` suite passed 222 tests in 30 files (plus 13
Remote Agents plugin-settings tests in the final combined repair run; the Remote
Agents suite previously passed 390 tests).

## Closed findings

Earlier review rounds raised findings and the final rounds verified their closure:

1. **Sanitizer/guard secret coverage** — all operation `task_payload`s recursively
   contribute secrets (including URL userinfo/query components); non-webhook result
   fields are strictly classified; result/error JSON is recursively validated in the
   guard; regression tests cover sanitize → generation build → publication guard.
2. **Owner Initialize proof binding** — initialization bindings now cover namespace,
   schema version, settings, revision, target and cluster through the shared payload
   hash, are restricted to `hindsight-memory`/schema 1 at service and reducer, and are
   covered by real broker/service/reducer tests plus negative namespace/schema tests.
3. **Runtime startup and immutability** — bounded readiness polling keeps a live
   process during warmup; Python bytecode writes are disabled for verification and
   supervision; `uv venv --relocatable` keeps launchers valid after staging moves;
   candidate verification failure refuses runtime start; migration backups and rollback
   are exercised.
4. **Backup schedule and lifecycle serialization** — scheduled backups are idempotent
   per interval and run through the transition queue; settings, lifecycle recovery and
   manual runtime operations are serialized; disposal rejects/skips queued transitions,
   waits for active ones and stops created runtime/timers.
5. **Writer generation fencing and safe reconfiguration** — gateway admission, backup
   publication and recovery retries require activation of the current writer
   generation; final backup pauses and drains gateway mutations and is rolled back/
   deferred safely on failure; successful snapshots preserve unexported memory across
   reconfigure and fallback; deferred settings do not block demotion or a new
   generation; exceptions release the mutation gate.
6. **Delivered credentials and local Git access** — delivered mesh credentials satisfy
   activation readiness through the unified resolver; first-run credential/status
   checks probe the validated draft remote for verified Git helper/SSH access without
   saving settings; `verifyRepository` uses the stored DSH Git token through the
   ephemeral askpass environment; credential status stays draft-consistent after an
   approved LLM save.
7. **Restore fidelity and cleanup** — restore keeps a temporary anchor bank across all
   bank imports and removes it before gateway/export; verification paginates all banks
   and audit/LLM history with no-progress protection; configuration and history
   sections are compared against the verified generation; webhook bindings are reset
   for each fresh activation database; the bootstrap activation service is retained
   for late sidecar rehydration.
8. **Follower status, diagnostics and merge** — follower readiness requires confirmed
   writer readiness for the current generation; restored snapshots retain their
   actual generation timestamp; automatic conflict merge waits for the Hindsight
   operation to complete and reports failures without blocking memory; modal focus
   entry/trap/inert/restore behavior is tested.

## Coverage confirmation

- **2.1**: versioned managed runtime staging, latest-stable selection, candidate
  verification on a temporary database, migration backups and rollback — met.
- **2.2**: loopback binding, supervised activation, warmup/restart handling and
  no standalone/cluster store mixing — met.
- **2.3**: effective upstream config generation before import and loopback gateway
  routing with writer/generation fencing — met.
- **2.4**: logical-clock snapshot versioning, freshness ignoring volatile export
  timestamps, retained previous generations and writer-only publication — met.
- **2.5**: full-scope transfer backup, schema-aware webhook sanitizer/sidecar split,
  recursive operation sanitization, inert operation-history artifact and fail-closed
  checks — met.
- **2.6**: immutable Git generations, non-force publication, retry queue,
  divergent descendant publication, follower mirrors, writer-generation checks and
  quarantine/retention — met.
- **2.7**: restore reconciliation, closed-instance activation, composition/config/
  history verification, inert history loading, protected webhook rehydration,
  gateway-after-admission and automatic document merge isolation — met.
- **2.8**: explicit authorized first-cluster bootstrap, existing generation restore,
  standalone persistence and one-way standalone-to-cluster detach — met.
- **2.9**: unique-document automatic conflict merge with deletion/winner rules,
  sanitized losing archives and non-blocking failure reporting — met.
- **2.10**: replicated settings and secret readiness, delivered LLM/Git credentials,
  local Git helper/SSH readiness, sidecar delivery and runtime/configuration
  application — met.
- **2.11**: ownership/writer/runtime/health/freshness/mirror/outage/merge/webhook
  diagnostics and event escalation without secrets — met.
- **2.12**: strict versioned Hindsight settings schema, validation and cluster-policy
  storage transition — met.
- **2.13**: authenticated Host routes and workflow, owner authorization for cluster
  mutations, single-use proofs, secret-free responses and no auto-bootstrap — met.
- **2.14**: Hindsight Client settings section, approved status-first states, wizard,
  credential handoff, owner/busy/error feedback, recovery actions and accessibility
  behavior — met.
- **2.15**: integrated Settings journey over the real Client reducer/component and
  workflow service, including first-run, credentials, restore, reconfigure, outage/
  restore recovery and standalone flows — met.

## Bounded simplification outcome

The reviewer confirmed the final diff is minimal and removes stale binding state
without adding duplicate mechanisms. No further safe simplification was required for
acceptance.

## Boundaries

This record covers tasks 2.1–2.15 and the reviewed Lane 2 commit only. It is written
by the lead after the fresh reviewer returned PASS and does not review or mark its own
task 2.16 checkbox.

## UI evidence follow-up review

- **Reviewer/session**: `lane-2-reviewer-ui-refresh` (fresh read-only subagent)
- **Reviewed commit**: `35846f519`
- **Base**: `435dad7e8`
- **Verdict**: PASS
- **Findings**: none.

Rendered UI captures exposed two visible defects in the reviewed Client. The
credential dialog showed standalone wording on cluster pages; it now keeps read-only
priority, shows the standalone wording only for standalone policy, and shows
"Saving or replacing a cluster credential requires owner approval." for cluster
policy with matching EN/RU locale entries. Reconfigure save failure duplicated the
same error in the global notice and inline wizard alert; the view now suppresses the
matching global error while the wizard is open, leaving the inline alert
(`role="alert"`) and all non-matching notices intact. A UI regression test covers both
changes through the real store.

The fresh reviewer confirmed tasks 2.14/2.15 requirements (owner confirmation,
read-only, standalone, draft/error preservation, secret non-echo) are unaffected,
independently ran 10 `settings-ui`/`settings-journey` tests, checked `pnpm gen:check`
957 matches and `tsc --noEmit` clean, and confirmed both generated `lib/client.js`
copies match. The fix is a minimal view change with no new abstraction; no blocking
finding remained.

## Post-review credential-reuse amendment

- **Scope**: task 2.17 (DSH `DEEPSEEK_API_KEY` reuse gated on the `deepseek` provider; GitHub CLI/OneDev CLI token reuse; one readiness/runtime precedence; fail-closed unreadable credentials) and the amended `Cluster-wide settings and credentials` spec/design at plan-review round 10 PASS (`bf0938446`).
- **Round 1 reviewer**: `lane2-reviewer-credential`, fresh read-only, commit `50ae8171e` — **FINDINGS**: (1) configured GitHub CLI executable outside PATH was not used; (2) OneDev record read errors fell through to Git helper; (3) Git readiness cache could hide a newly unreadable credential; (4) empty dedicated LLM key diverged between status and runtime for resolve()/get() forms.
- **Round 2 reviewer**: `lane2-reviewer-credential-r2`, fresh read-only, commit `f733fb7f6` — **FINDINGS**: cached CLI result still returned a previously read OneDev token for up to 60 seconds after the OneDev record became unreadable; readiness/verify must fail closed before Git. Repair: cache only the GitHub CLI lookup result and re-read OneDev records on every resolution; added a readable-to-unreadable OneDev test verifying readiness and verify refusal before any Git request.
- **Round 3 reviewer**: `lane2-reviewer-credential-r3`, fresh read-only, commit `63940d077` — **FINDINGS**: the OneDev transition test used an HTTPS remote against an HTTP counter server, so assertions could pass even if Git launched and failed on TLS; the test did not directly count Git launches. Repair: `host.test.ts` now wraps `gitOutput` through a mocked `export-git` module and resets a call counter before the unreadable probe and verify, asserting zero Git calls for each. Source caching fix unchanged.
- **Round 4 reviewer**: `lane2-reviewer-credential-r4`, fresh read-only, commit `ca14847e3` (rebased as `d5de4576aebf30e00c658a9dd02ef08d39b285d2`) — **PASS**. No blocking findings. The `gitOutput` module mock intercepts `lib/export-git.js` imported by `lib/host-controller.js`, counts real calls before delegation, and the OneDev transition test asserts zero Git launches separately for readiness probe and verify; previous fixes remain intact and generated/vendored files match.
- **Status**: **PASS** for task 2.18; same patches were rebased onto latest `origin/main` (`08e8c3d22`) as `82730bc85`, `0a8f326a4`, `a59767955`, `d5de4576a` (+ docs `24c7ae4bf`). Full gate at `24c7ae4bf`: 342 test files passed / 1 skipped, 4368 tests passed / 5 skipped, build 27 packages / 12 bundles, gen:check 1001, validate:repo 2479, clean diff. Prior Lane 2 PASS verdicts apply only to their recorded commits; full Hindsight suite 31 files / 247 tests passed at `ca14847e3`.

## Post-review branch-default and owner-progress fix

- **Scope**: task 2.19 — first-run wizard branch defaults to `main`; owner confirmation shows Approved/applying state with first-start note and hides expiry/link.
- **Reviewer**: `lane2-reviewer-ux`, fresh read-only, commit `9fc9d737d` — **PASS**. No blocking findings. Default `main` applies only when no saved branch exists; empty saved branch is not replaced and remains invalid; Back/Cancel unchanged. Applying shows Approved, starting text and multi-minute note, hides expiry and verification link, disables Cancel; waiting/denial/expiry/retry/proof behavior unchanged. EN/RU keys consistent; generated and vendored clients match.
- **Status**: **PASS** for task 2.20 at `9fc9d737d`; non-blocking notes: add tests for a non-`main` saved branch and clearing the field; starting text is generic for credentials/settings operations.
