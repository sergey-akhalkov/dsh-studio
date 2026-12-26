# Tasks

## 1. Shared read-only checker — `packages/plugin-dependencies/`

- [x] 1.1 Extract the bounded inventory check into a reusable export that takes a checkout root and an
      inventory and returns the existing per-row outcome; verify the dashboard route and its installed
      inventory read are unchanged with the existing route tests.
- [x] 1.2 Add tests for a target-checkout inventory, a missing inventory, one failed source, the request and
      deadline bounds, and the redirect refusal; verify the new suite and the existing check suite pass.
- [x] 1.3 Document the shared check contract in the plugin README or the package doc block; verify
      `pnpm exec biome check` on the edited files.

## 2. Registry, label, preflight, and schedule — `packages/plugin-backlog/src/host/`

- [x] 2.1 Add `dependency-update` to the accepted job kinds and the default job (`skill:
      backlog-dependency-update`, disabled, cap 1, `DTSTART:20260101T000000Z` + `RRULE:FREQ=DAILY`); verify
      the registry tests cover the new default, an override, and the unknown-kind message.
- [x] 2.2 Add the `labels.dependencies` key with the `dependencies-updates` default and the conditional
      preflight check (label, inventory, app); verify a missing label stops with the exact remedy and writes
      nothing.
- [x] 2.3 Verify the bootstrap creates exactly one `Backlog: dependency-update` task when enabled and the
      sync edits or removes it; extend the existing schedule tests and keep the other jobs unchanged.

## 3. Dependency Host tool and procedures — `packages/plugin-backlog/src/host/`

- [x] 3.1 Add the `backlog_dependency` tool with `check`, `prepare`, and `open` actions under the existing
      lease and checkout lock; verify a locked checkout waits, the expected branch is checked after
      acquisition, and a second scheduler is refused.
- [x] 3.2 Implement the `check` action over the target checkout inventory and record the selected and skipped
      rows; verify every row gets a state, one failed source leaves the others, and no stale result is used.
- [x] 3.3 Implement the procedure table for the repository pin rows (`hindsight-package`, `fflate`,
      `mcp-client`, `yaml`, `schemastery`, `openai-codex`, `serena-agent`, `pnpm`) and verify each edit touches
      only the owning document, the inventory, and the lockfile only where that row manages a lockfile
      (`serena-agent` is a PyPI pin in `defaults.yml` and keeps `pnpm-lock.yaml` unchanged).
- [x] 3.4 Implement the script, commit, and fork procedures (`openspec-assets` linked with `openspec-cli`,
      `ponytail-assets`, `huashu-design`, `answer-me-with-html`, `codex-fork`) and verify the documented
      command runs, the linked pair requires the same admissible target, the fork tests run, and a missing
      script or a conflict fails the row with one remedy. Verify the OpenSpec updater stages and validates the
      complete generated asset set and lock before atomically replacing the live pair, preserves user and
      unrelated files, and keeps the previous set on any preparation failure.
- [x] 3.5 Implement the installer, engine, and machine procedures (`hindsight-embed`, `dsh-engine`, `node`,
      `uv`, `rtk`, `python`, `playwright`, `ffmpeg`; the historical `nuphus-mcp` retirement fixture is routed
      through `retire` and is not a current inventory row); verify exact idempotent commands bind a confirmed
      version target, a documentation-only row (including `uv` and `playwright`) is reported as an owner
      action instead of being guessed or executed, `latest` never executes a command, and missing owner tools
      never enter the applied procedures or block publication of independent routine rows.
- [x] 3.6 Implement `prepare` to apply only a selected row's supported procedure and `open` to refuse an
      unsupported row, an already-open dependency pull request, or a failed gate; verify the refusal messages.
- [x] 3.7 Accept the skill's assessments in `prepare` and persist them in the dependency report before
      any procedure. Test source references, compared capabilities, explicit `no-overlap` and decisions
      per plugin and capability. Verify a missing source, one undecided finding or an unsupported `retain`
      in the last row prevents all edits and machine commands and identifies the missing evidence.
- [x] 3.8 Route `retire` and dependent rows to the normal OpenSpec process. Test full and partial coverage,
      a justified `retain` and reuse of `remove-nuphus-mcp-plugin` for a `dsh-engine` fixture. Verify the
      report lists the migration and verification work, no duplicate change is created and only unrelated
      routine procedures run.
- [x] 3.9 Bind assessments to the fetched SHA, row id, current value and target. Test restart with
      matching and changed inputs. Verify stale evidence blocks successful completion even without a
      pull request and a planned retirement stays pending until verified.

## 4. Publication gate and the aggregated pull request

- [x] 4.1 Implement the ordered gate (`pnpm gen`, `pnpm check`, `pnpm gen:check`, `pnpm validate:repo`,
      `pnpm validate:composition`, `pnpm validate:installer`, per-row verify) and verify a non-zero exit
      opens no pull request and names the command.
- [x] 4.2 Implement the branch, title, configured label defaults, body sections, app author, read-back,
      no-version-bump, no issue-closing reference (ordinary technical prose allowed), private-data refusal,
      pre-push verified-SHA journaling, and one-open-pull-request rule; verify with the existing stubbed `gh`
      fixtures.

## 5. Monitor, board, and release boundary

- [x] 5.1 Add `automation/dependencies/` to `pullRequestKind` and the monitor's presentation/approval path;
      verify the owner APPROVED review on the presented head merges on green, a new head invalidates it, a
      refreshed head is rebound to intact saved evidence under the checkout lock before presentation/merge
      through the writer's active lease attempt and report compare-and-set recording its owner pair and
      attempt with post-write evidence proof, a rebind without authority is refused with the report preserved,
      and app/foreign reviews merge nothing.
- [x] 5.2 Implement the dependency remark, base-merge conflict, stall, and repeated-failure paths; verify a
      changes-requested remark or comment requiring a fix updates the branch, an answer-only question keeps
      the head (routed to the original issue session only when the pull request carries an issue binding, and
      through the monitor's owner-reply confirmation for a standalone dependency pull request with no issue
      session), and a force-push is never attempted.
- [x] 5.3 Add the dependency row to the owner board and verify it lists the open pull request, its state, and
      the next owner action without a change.
- [x] 5.4 Verify the shared release planner includes merged compatible dependency updates as compatible
      maintenance classified as a patch together with implementation commits, opens no managed release pull
      request solely for a dependency merge, and the enabled daily release job may prepare that patch.

## 6. Skill, registration, and documentation

- [x] 6.1 Add `packages/plugin-backlog/assets/backlog-dependency-update/SKILL.md` and register it in the
      plugin's skill list. Require research between `check` and `prepare`, source references,
      `no-overlap` or a justified `retire` or `retain` decision for each finding, and a separate retirement
      item. Verify the instructions, completion rule and catalog in
      `packages/plugin-backlog/test/skills.test.ts`.
- [x] 6.2 Document the job, its configured label default, schedule (including the monitor lock overlap),
      procedures, merge rule, release classification, disabled default, and rollback in `docs/plugins.md`;
      verify `pnpm exec biome check` on the edited page.
- [x] 6.3 Run `pnpm gen` and `pnpm build` for the setup vendor and the new skill registration; verify
      `pnpm gen:check` and `git diff --exit-code` are clean after the build.

## 7. Integration

- [x] 7.1 Run `pnpm check` and `pnpm validate:repo` against the implemented change; verify every suite passes.
- [x] 7.2 Run `pnpm validate:composition`, `pnpm validate:installer`, and `pnpm workflows:parity --check`;
      verify each exits zero.
- [ ] 7.3 Verify the parent `add-backlog-automation` archive and the `backlog-automation` main spec exist,
      then sync this change's `backlog-automation` delta without forcing it earlier.

## 8. Dependency Host tool ownership and re-check contracts

- [x] 8.1 Verify the recorded checkout binding refuses `check`, `prepare`, and `open` on an unbound root
      before any lease, token, or write; verify the owner's main checkout stays untouched.
- [x] 8.2 Verify one lease covers `check`, `prepare`, and `open`, competing runs are refused, an expired
      takeover is journaled and reconciled before writes, the report carries the owning pair and attempt,
      and the report compare-and-set holds the lease state lock so takeover waits for an in-flight write.
- [x] 8.3 Verify a re-check carries intact procedures, assessments, deferred retirements, gates, and actions;
      invalidates them on tree or pin drift; refuses to re-decide an applied row; and blocks `open` for a
      row recorded as both applied and deferred, a failed or missing gate, or stale evidence.
- [x] 8.4 Verify an already-open dependency pull request is found by branch prefix after the configured
      label changes.

## Workflow follow-up

- Archive this change after the parent change is archived and every checked task holds a current review PASS.
- Run `pnpm reviews:check --change add-dependency-update-automation` before archiving.
