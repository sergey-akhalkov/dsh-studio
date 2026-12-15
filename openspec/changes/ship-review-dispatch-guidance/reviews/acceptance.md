# Acceptance evidence: task 3.3

Isolated acceptance of the packaged setup for `ship-review-dispatch-guidance` task 3.3, run on
2026-12-14 against revision `4dd4f61a2048856fb34d50be828753516ef8de25` (branch
`lane/dispatch-guidance`). Every run used throwaway `DSH_HOME`, profiles, workspaces, Git
repositories and a throwaway package copy under `.tmp/review-dispatch-accept/`; the live harness home
and Desktop profile were not used.

The lane merged `main` fast-forward to `cb9326672c1452c8ddbb866eaf4223ac2a19a112` on 2026-12-14.
The packaged `contract.md` and `task-lanes.md` assets, their source copies, and the shipped
`reviewAutostart`/`reviewers` defaults remained unchanged at that revision; the narrow checks below
were re-run on the merged checkout.

## Reproduction and harness

- CLI: `pnpm dlx @deepseek-ai/dsh@0.2.2-rc.2 --version` printed `0.2.2-rc.2` with exit code 0.
  That version is inside the shipped `enginesDsh` range `>=0.2.2-rc.2 <0.3.0`.
- Driver: `node .tmp/review-dispatch-accept/driver.mjs` exited 0 with result `PASS` and 53/53
  checks. The ignored driver, fixture and run records stayed under `.tmp/review-dispatch-accept/`
  and were not committed. The measured run root was
  `.tmp/review-dispatch-accept/run-2026-12-14T11-48-30-756Z/`.
- The driver booted the real DSH CLI once per scenario with a fresh profile in a throwaway home.
  The `accept` profile linked the generated `packages/setup` bundle (`@dsh-studio/setup`) and a
  local fixture registering a scripted `local-test` LLM route; the run used `agentPreset:
  "standard"`. The profile disabled unrelated external plugins (hindsight, telegram, notifications,
  nuphus-mcp, mcp-lazy) and overrode only the workflows reviewer transport to deterministic
  `local-test`/`fake` verdicts. The `accept-red` profile linked a throwaway copy of
  `packages/setup`.
- The fixture drove real sessions and executed the registered `skill` and `workflows` tools through
  the real host tool executor. Scripted reviewers only supplied deterministic `PASS` verdicts.

## Packaged defaults

Parsed from the packaged `packages/setup/cordis.patch.yml`:

- `reviewAutostart: false`.
- `reviewers.codex`: `provider: spawn`, `agentOptions.provider: codex-cli`, `model:
  gpt-6.3-astra`, `reasoningEffort: xhigh`, `fallback: flash`.
- `reviewers.flash`: `provider: spawn`, `model: deepseek-flash`, `reasoningEffort: max`.

Vendored assets match their sources byte for byte:

| Asset | SHA-256 |
| --- | --- |
| `contract.md` (source and packaged copy) | `aa30fd19f19b678586a66c83faad23dda9846291a5e0b1810ea0492a94e20465` |
| `task-lanes.md` (source and packaged copy) | `936772916077eb8122b1d29b3df729b0eb5b91f6a8f7555387125daa7b3ceaed` |

## 1. Contract before skills and loaded apply skill

The workspace was an unrelated project with no local DSH instructions or `.dsh/skills`.

- The first main model request (`systemChars: 20196`) already contained both tactics:
  `workflows(action: "start", all: true)` with calling-session/workspace scope, and the
  lane-worktree-before-merge instruction. No skill had been invoked and no workflow run existed.
  The request's tool list included `skill` and `workflows`.
- The fixture then called the real `skill` tool with `{ "name": "openspec-apply-change" }`. It
  returned 15,588 characters whose whitespace-normalized body contained: the batch invocation,
  calling-session/workspace scope, `selector-free`, `already live`, the targeted
  `definitionId: "task-review"` form, `session rooted in that lane's own worktree`,
  `openspec/changes/<change>/reviews/<taskId>.json`, both `.dsh/workflows/runs/` and
  `.dsh/workflows/records/`, `revision still needs its integration review`, frozen-snapshot and
  live-fallback guidance, and no `task_progress`. All 18 contract/skill checks passed.

## 2. Batch dispatch and lane worktrees

### Batch in one workspace

A temporary Git repository contained a fake OpenSpec change with checked sections `Lane one` and
`Lane two` (one checked task each) plus an unchecked tail task. After a real `workflows` `note`
attributed the change to the session, one real `workflows` `start { "all": true }` call returned:

```text
3 due review units: 3 started, 0 refused, 0 already live
- accept-dispatch spec-review spec: started
- accept-dispatch task-review Lane one: started
- accept-dispatch task-review Lane two: started
```

Reviewers were held while a second identical call ran. It returned:

```text
3 due review units: 0 started, 0 refused, 3 already live
- accept-dispatch spec-review spec: live
- accept-dispatch task-review Lane one: live
- accept-dispatch task-review Lane two: live
```

There were exactly three distinct reviewer activations, one per unit key
(`review:accept-dispatch:whole:spec`, `review:accept-dispatch:section:Lane one`,
`review:accept-dispatch:section:Lane two`). Both portable task approvals
(`1776541d8684436c.json`, `52975f7ab4b657cc.json`) were `PASS`, and the local records contained one
`spec-review` `PASS` and two `task-review` `PASS` records.

### Lane worktree review during an integration merge

The second temporary Git repository had an integration `main` checkout and two sibling worktrees,
`lane-one` (`lane/one`) and `lane-two` (`lane/two`). The lane branch checked all three tasks and the
integration checkout advanced another branch (`other-change`).

In the `lane-one` worktree, the owning session called real `workflows` `start { "all": true }`:

```text
5 due review units: 4 started, 1 refused, 0 already live
- accept-dispatch integration-review integration: refused (integration review for "accept-dispatch" is not ready: chec…)
- accept-dispatch spec-review spec: started
- accept-dispatch task-review Lane one: started
- accept-dispatch task-review Lane two: started
- accept-dispatch task-review Tail: started
```

The four startable reviewers were held; the driver then ran `git merge --no-ff --no-edit
other-change` in the integration checkout and released them only afterward. The lane worktree
produced four local `PASS` records (three `task-review`, one `spec-review`) with `reviewMode:
snapshot` and no fallback reason; no record or run text contained `reviewed-inputs-changed`.
`lane-one/.dsh/workflows/runs/` held four run files. The integration checkout had no
`.dsh/workflows/runs` or `.dsh/workflows/records` before the lane merge, and the sibling `lane-two`
worktree had no run or record files.

The three portable task approvals (`1776541d8684436c.json`, `52975f7ab4b657cc.json`,
`cdc236649f7e7a01.json`) were committed on `lane/one`; the commit contained only those three
`openspec/changes/accept-dispatch/reviews/<taskId>.json` files and no `.dsh/` path. After merging
`lane/one` into the integration `main`, all three approvals were present there through Git while
the integration checkout still had no `.dsh/workflows/runs` or `.dsh/workflows/records`: local run
and record files stayed in the originating worktree.

### Combined revision still requires integration review

On the combined integration checkout after both merges, a fresh owning session again used real
`workflows` `start { "all": true }`. Because the merged portable approvals travel without the local
records, the first call started four units (spec-review and three task-review units) and refused
`integration-review` as not ready. After those local task/spec records settled, a second
`start { "all": true }` call returned `1 due review units: 1 started, 0 refused, 0 already live` and started
`accept-dispatch integration-review integration`. Its fresh local `integration-review` record is
`PASS` on the combined revision. The combined checkout's local records then contained `PASS` for
`integration-review`, `spec-review`, and all three `task-review` units.

## 3. Red evidence on pre-change assets

A throwaway copy of `packages/setup` was made under the same run root; its vendored `contract.md`
and `task-lanes.md` were replaced with the versions from `8103c13d5^` (read with `git show`), and
the `accept-red` profile linked that copy. The same driver, fixture, workspace shape and
`contractEvaluation` ran unchanged.

- Green profile: all contract and skill checks true (section 1).
- Red profile: the same scenario process completed with `ok: true` and the `skill` tool executed,
  but evaluation failed with 12 failed checks: `promptHasBatchInvocation`,
  `promptHasSessionWorkspaceScope`, `promptHasLaneWorktreeBeforeMerge`,
  `promptHasBothTactics`, `skillHasBatchInvocation`, `skillHasSessionWorkspaceScope`,
  `skillHasNoSelectors`, `skillHasAlreadyLive`, `skillHasLaneWorktree`,
  `skillHasPortableApprovalPath`, `skillHasLocalRunRecordDirs`, and
  `skillHasIntegrationReview`.
- The red first model request had neither tactic (`systemChars: 20192`), and the loaded apply
  skill lacked the batch, lane-worktree, approval-handoff, and integration-review guidance.

## Narrow checks

Run in the lane worktree on the merged evidence revision `cb9326672c1452c8ddbb866eaf4223ac2a19a112`
(no full gate, build, or live review):

| Command | Result |
| --- | --- |
| `pnpm gen:check` | exit 0; `964 generated files match (29 plugin(s))` |
| `pnpm validate:repo` | exit 0; `2289 file(s) scanned, 29 plugin package(s), AGENTS.md 16000 bytes (budget 16000), no problems` |
| `pnpm exec openspec validate ship-review-dispatch-guidance --strict` | exit 0; `Change 'ship-review-dispatch-guidance' is valid` |
| `git diff --check` | exit 0; no whitespace errors |
| Biome | not applicable: `openspec/` is excluded by `biome.json` (`!openspec`); no non-openspec file changed |

## Scope limits and task 3.4 remainder

Task 3.3 is satisfied by the isolated packaged-setup acceptance above. Task 3.4 is not claimed
here: the lead's single integration batch must run `pnpm validate:repo` and `pnpm check` on the
pinned combined revision (currently `cb9326672c1452c8ddbb866eaf4223ac2a19a112`, or the lead's
pinned integration revision), then verify `git diff --exit-code` after the build and
`pnpm gen:check`. Record the tested revision and results here, then tick 3.4. No `pnpm check`,
`pnpm validate`, or `pnpm build` was run in this lane so that batch remains the lead's gate. The
task-review wave for 3.4, delta sync into the main specs, and archive remain with the lead.
