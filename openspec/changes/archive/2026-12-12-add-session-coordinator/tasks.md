# Tasks

## 1. Package metadata and Host service (serial, owns the package manifests, `packages/plugin-coordinator/src/host`, Host tests, and `docs/plugins.md`)

- [x] 1.1 Create `packages/plugin-coordinator/package.json`, `cordis.fragment.yml`, `locale/en.json`, `icon.svg`, and the package `tsconfig.json` using the Host and Client plugin checklist. Verify the repo version, exact `engines.dsh`, Host and Client exports, publishable files, DSH dependency pins, slot-provider injection, UI primitives external, and absence of install-time scripts. Verify the fragment declares the globally unique row `dsh-studio-coordinator`.
- [x] 1.2 Freeze the Session-ID-based coordinator lookup shared by Host and Client, including an ordinary root fixture and a coordinator fixture with the same display title. Verify the fixtures distinguish the rows without parsing their titles. Commit the change directory and shared contract before dispatching the Host and Client lanes.
- [x] 1.3 Register the Host plugin and its configurable thresholds. Implement the storage-domain board and Session-ID lookup. Test reconstruction from persisted manager, topic, message, decision, and lease records with fresh Host state.
- [x] 1.4 Implement root-only escalation, same-workspace peer discovery, first-use creation, and reuse or resume. Test a lone root, a direct subagent call, peers in another workspace or Host, two simultaneous first escalations, a resumable manager, and a user-archived manager. Assert the manager is a parentless root with the expected workspace, title, and pin.
- [x] 1.5 Implement quiet and immediate rotation and board-based handover. Test values just below and exactly at each threshold, open versus closed topics, generation turnover, and a successful turn between failures. Verify that retirement leaves a readable chat, a successor receives the board without the old transcript, and a retired manager cannot overwrite the successor's outcome.
- [x] 1.6 Wire the coordinator prompt, scoped `ask_user_question` guard, publication, lease updates, and root notices. Test delivery through `followup` to an idle root and `inject` to a working root with the custom source. Verify a user-typed constraint reaches the coordinator, the guard applies to its agent, and a coordination decision confers no destructive-action approval.
- [x] 1.7 Implement fallback for timeout, unavailability, and failure. Use a controlled clock to test before and at 30 minutes, an overridden deadline, and restart across the deadline. Assert one recorded outcome and reason even if a late answer arrives. Verify holder retention, an unassigned tie, unchanged write scope, and delivery to the asker.
- [x] 1.8 Document the escalation result, coordinator lifecycle, configuration defaults, fallback, authority limits, and one-Host boundary in `docs/plugins.md`. Verify the documented values against the Host tests and run the scoped Host suite.

## 2. Sidebar mark (owns `packages/plugin-coordinator/src/client`, Client tests, and the plugin row in `README.md`)

- [x] 2.1 Register `sidebar.session.row.leading` using `packages/plugin-workflows/src/client/index.tsx` as the slot precedent. Render `IconUsersOutlineRegular` only for a coordinator Session ID. Verify 14 px sizing in the 16 px cell, the tertiary label token, no background or badge, and the localized accessible name and tooltip `Coordinator session`.
- [x] 2.2 Add the Client bundle smoke test with a fake `window.__ModuleLoader__` and module table. Assert the package ID, service injection, and slot registration. Exercise idle and running rows, a return to idle, and an ordinary Session with the same title. Verify the single icon, stock spinner precedence, ordinary state dot, and title without an emoji prefix.
- [x] 2.3 Add the root `README.md` plugin row with its package name, purpose, sidebar mark, and configuration summary. Check its wording against the Client behavior and run Biome on the touched Markdown.

## 3. Setup integration and verification (serial, owns root build configuration, `pnpm-lock.yaml`, `packages/setup/defaults.yml`, and generated output)

- [x] 3.1 Add the package reference to root `tsconfig.json`, run `pnpm install` at the repository root, and add the complete `dsh-studio-coordinator` configuration to `packages/setup/defaults.yml`. Verify all six defaults against the spec and cover setup composition with both the shipped values and a complete profile override.
- [x] 3.2 With no live review running, run `pnpm build` and then `pnpm gen` so the setup vendors the built Host and Client. Commit the generated plugin `lib` and `cordis.patch.yml` plus the generated setup manifest, patch, and vendored files. Verify `pnpm gen:check` passes and the setup contains one coordinator row.
- [x] 3.3 Run `pnpm exec vitest run packages/plugin-coordinator/test`, format touched documents with Biome, and run `openspec validate add-session-coordinator --strict`. Run `pnpm validate` for the shared-code handoff, including `pnpm check`, generation drift, and the repo, composition, and installer validators. Verify a rebuild of the committed result leaves `git diff --exit-code` clean.
- [x] 3.4 Run acceptance in a throwaway `DSH_HOME` with two live roots in one workspace. Verify escalation creates one pinned chat, a user-supplied constraint reaches it, both roots receive the recorded outcome, and the sidebar switches between icon and spinner. Inspect the tooltip and accessible name in the stock UI. Restart the isolated Host and verify the board and lease holder survive.

### Workflow follow-up

- Use `workflows` for spec review, due task-lane reviews, and integration review. Before archive, run `pnpm reviews:check --change add-session-coordinator` and verify current task-review PASS coverage for every checked task.
- After the review and archive gates pass, sync the `session-coordinator` delta into the main specs and archive the change.
