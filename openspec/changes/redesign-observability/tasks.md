# Tasks

## 1. Contracts and extraction

- [ ] 1.1 Freeze the report contract in `packages/plugin-observability/src/host/report.ts`: `PluginRow`, `PluginStatus`, `PluginListStatus`, `FailureGroup`, `FailureOccurrence`, `FailureTraceEvent`, and `Range` with `all`; add fixtures under `test/fixtures/` and commit the change directory plus these contract files before any parallel work. Verify `pnpm exec tsc -p packages/plugin-observability` and `git status --short` show a clean contract commit.
- [ ] 1.2 Add `src/host/redact.ts`: mask keys matching the token/secret/password/key/credential/authorization/cookie set, mask bearer and common key-prefix values, and bound a string with an ellipsis; verify `test/redact.test.ts` covers keys, bearer, `sk-`, `gh*`, nested JSON, a path that must not be masked, and both bounds.
- [ ] 1.3 Extend `TraceRecord` with `errorMessage`, `argumentsExcerpt`, and `durationMs`; extract the joined tool-result text and the turn/end `reason.error.message` in `extractRecords`, pass the failed call's raw arguments through the redactor, and compute the call-to-result duration from the existing call map. Verify `test/records.test.ts` covers text join, truncation, missing call, missing arguments, turn failure, and duration.
- [ ] 1.4 Add a `buildFailureGroups` host module: owner from the first matching configured signal predicate (`matchesOwnedTool` semantics), identity fallback, per-group counts, recovery, first/last, latest occurrence, and the 8-event trace window. Verify `test/groups.test.ts` covers the key, argument-scoped ownership, turn failures, cuts, unattributed failures, and the trace bounds.
- [ ] 1.5 Add a `buildPluginRows` host module: read `configEditor.entries()` through the optional-service pattern, select `@dsh-studio/plugin-*`, join by short id, keep configured-only rows, set `not instrumented`, and return `pluginListStatus`. Verify `test/plugins.test.ts` covers a joined row, an installed-only row, a configured-only row, a missing service, a throwing service, and no duplicate rows.

## 2. Report and route

- [ ] 2.1 Add `all` to `aggregate.ts`/`reader.ts`: window from 0 to now, no baseline, 30 equal buckets for the legacy series, every session in scope. Verify `test/aggregate.test.ts` and `test/report.test.ts` cover the window, the bucket count, the absent baseline, and child sessions.
- [ ] 2.2 Wire `failureGroups`, `plugins`, and `pluginListStatus` into `buildReport`/`computeReport` after session titles are attached; keep every existing field and the legacy views unchanged. Verify `test/report.test.ts` asserts the additive fields and that `failureTotals` still counts the whole window.
- [ ] 2.3 Extend the route: accept `range=all`, keep the range validation, `no-store`, and connection check, and add no new route. Verify `test/route.test.ts` covers 200 for all, 400 for an unknown range, 401/403 unchanged, and a payload carrying `plugins` and `failureGroups`.
- [ ] 2.4 Enforce the report bounds and redaction at the boundary: at most 100 rendered groups, 8 trace events, 2,000 message characters, 1,500 argument characters, and no secret-like value in the JSON. Verify a route/report test with a secret-like message and an oversized argument.
- [ ] 2.5 Add a budget check for the read path: the new fields add no extra session read, and an unchanged report is served from the 10-second in-memory cache. Verify `test/cache.test.ts`/`test/report.test.ts` or a focused timing assertion records the evidence.

## 3. Client shell and Plugins tab

- [ ] 3.1 Split `src/client/index.tsx` into a shell plus `plugins.tsx`, `errors.tsx`, `detail.tsx`, and `legacy.tsx` while keeping registration, the `dsh-obs-*` prefix, and the existing locale binding. Verify the existing client suite still renders the view and the package builds.
- [ ] 3.2 Build the shell: Plugins/Errors tabs with the ARIA tab model, range selector including All, window line, and the More menu (Dashboard, Episodes, Hypotheses). Verify `test/client.test.ts` covers tab keyboard navigation, default selection, range refetch, and the More menu.
- [ ] 3.3 Build the Plugins table: one row per plugin with status, observed, errors, error rate, last error, last activity; filters All/Errors/Silent/Not loaded and text; guidance, not-instrumented, and configured-only groups. Verify `test/client.test.ts` covers the rows, the filters, the status words, and the separate groups.
- [ ] 3.4 Build the plugin expansion: goal/trigger/observed-via, exception groups, the selected group's latest occurrence (message, context, arguments excerpt, trace), and the failure-count link to Errors filtered by the plugin. Verify the expansion and the filtered Errors selection in `test/client.test.ts`.
- [ ] 3.5 Cover the Plugins states: loading, no sessions, no errors, report error with retry, filtered empty, `pluginListStatus: unavailable`, and guidance-only. Verify each state renders its sentence and no false healthy claim.
- [ ] 3.6 Cover accessibility: focus restoration after selection, `aria-expanded`/`aria-controls`, table semantics, focus rings, reduced motion, and text-only status. Verify `test/client.test.ts` asserts the roles and attributes.
- [ ] 3.7 Compare the Plugins tab side by side with `.dsh/design/observability-plugins.html` at 1240 px, 900 px, and 600 px: header, range group, verdict strip, tabs, search and chips, the seven columns, the expansion, exception rows, occurrence block, actions, and the guidance/not-instrumented sections. Record the checklist and fix every deviation or get the owner's approval; verify the signed checklist is committed with the task evidence.

## 4. Errors tab

- [ ] 4.1 Build the group table: Exception (name · code + redacted message excerpt), owner, events, sessions, recovered, last seen; sorted by last seen; filters plugin/scope/text and a turn-cuts filter. Verify `test/client.test.ts` covers sorting, filters, the unattributed group, and the cut group.
- [ ] 4.2 Build the detail: message, owner, severity, counts, first/last, occurrence strip, latest occurrence facts, arguments excerpt, trace with the failed event marked, the truncation note, and the “no stack recorded” statement. Verify the detail test covers a tool failure, a turn failure, and an absent trace/arguments case.
- [ ] 4.3 Wire the actions: Open in Trajectory for the current call, open another session, fix in a new session with a bounded prompt that appends to an existing draft, and copy with redacted values. Verify the action tests cover each availability rule and the copy text.
- [ ] 4.4 Cover the Errors states: no failures, filtered empty, report failure, degraded client, and a cut-only window. Verify each state and the error-headline exclusion of cuts.
- [ ] 4.5 Compare the Errors tab side by side with `.dsh/design/observability-issues.html` at 1240 px, 900 px, and 600 px: the group table, filters, sort label, master-detail split, selected group header, counts strip, occurrence strip, latest facts, arguments, trace, sessions list, and stack note. Record the checklist and fix every deviation or get the owner's approval; verify the signed checklist is committed with the task evidence.

## 5. Legacy integration and cleanup

- [ ] 5.1 Keep Dashboard, Episodes, and Hypotheses under More with their current report data; point the Dashboard failure count at the Errors tab; keep the legacy range behavior for Session/Day/Week/Month and define All. Verify the legacy views still render and the Episodes/Hypotheses tests pass.
- [ ] 5.2 Remove the old plugin cards and the flat failure list from the client, along with their locale strings and CSS; update `test/client.test.ts` and any report tests that asserted them, without changing the legacy analytics tests. Verify the suite passes and the removed strings/classes have no references.
- [ ] 5.3 Add the new locale strings and styles using the published `--dsw-*` tokens and the existing `dsh-obs-*` prefix; verify the narrow-width layout at 900 px and 600 px, the focus ring, and the colour-independent status.
- [ ] 5.4 Update `docs/plugins.md` (Observability section) and the package description for the two-tab view, the More menu, the redacted detail, and the All range; verify the documented behavior matches the shipped UI and the doc links resolve.

## 6. Integration and gate

- [ ] 6.1 Run the narrow suites for the touched host and client tests, then typecheck and lint the package; record the exact commands and results.
- [ ] 6.2 Run `pnpm build`, open the Web dev host, and verify the two tabs against real profile data: a plugin with errors, an unattributed group, a guidance plugin, a not-instrumented plugin, and the All range. Compare the running view with both `.dsh/design/` mockups and record the evidence; do not restart the host.
- [ ] 6.3 Run `pnpm gen:check`, `pnpm validate:repo`, and `pnpm check`; then `pnpm build && git diff --exit-code` and the runtime budget for the touched suites. Record every result.
- [ ] 6.4 Run the full route/report/client regression after the final integration commit; confirm no existing legacy test regressed and the change artifacts are committed.

## Workflow follow-up

- Run the task-review gate for every checked task and record a committed `reviews/<taskId>.json` PASS before archiving (`pnpm reviews:check --change redesign-observability`).
- Run the integration review for the implemented change; record the PASS and the review evidence.
- Archive the change after the spec sync and the review gates pass; verify the archived spec contains the new requirements and scenarios.
- No GitHub issue is fixed by this change, so no `Fix`/`Refs` line and no `pnpm issues:close` step is required.
