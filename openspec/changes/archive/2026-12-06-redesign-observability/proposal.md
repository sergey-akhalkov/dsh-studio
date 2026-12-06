# Proposal

## Why

The shipped Observability view is a four-tab dashboard with about twenty panels. Its error data is
scattered across plugin cards, a collapsed flat failure list, scorecards, and a tool distribution. A
reader cannot answer the two questions that matter in one pass: “are my plugins working?” and “what
exactly failed, how often, and under what conditions?”. The flat failure list deliberately drops the
error message and tool arguments, and an exception repeated twenty times looks like twenty unrelated
entries, so understanding a failure requires opening the session log by hand. The view was designed
around aggregate product metrics, not around the plugin-and-error health question the owner now has.

## What Changes

- Replace the default view with two primary tabs: **Plugins** and **Errors**. Plugins is the default.
- Add a plugin health table: one row per installed `@dsh-studio/plugin-*` entry joined with the
  configured signal/guidance rows; status, observed calls, errors, error rate, last error, last
  activity. Guidance readiness and installed-but-uninstrumented plugins are separate, honest groups.
- Add exception grouping: one row per plugin owner plus error identity (`name`/`code`), with event and
  session counts, recovery count, first/last seen, and a latest occurrence.
- Add a bounded, redacted failure detail: error message, session/turn/step/tool/call/duration, a
  tool-arguments excerpt, and a trace of up to eight recorded events. Actions: open in Trajectory,
  open another session, fix in a new session, copy.
- Attribute a failed tool result to the configured signal row that owns its tool; mark everything else
  “not owned by a plugin”. Turn cuts stay distinct from errors.
- Add the **All** range across every session in scope; Day, Week, and Month keep their current buckets.
  All uses 30 equal buckets for the legacy charts and has no baseline.
- Keep the legacy analytics: Dashboard, Episodes, and Hypotheses move behind a **More** menu. The old
  plugin cards and flat failure list are removed because the new tabs supersede them.
- State the boundaries in the view: no JavaScript stack is recorded, a plugin with no signal row is not
  instrumented rather than healthy, and an error with no owner is not blamed on a plugin.
- Nothing is persisted: messages and arguments are read from the existing session log on demand, and
  the report remains a single read-only route with in-memory caches only.
- The two approved mockups, `.dsh/design/observability-plugins.html` and
  `.dsh/design/observability-issues.html`, are the presentation contract. Acceptance compares the
  running view with them at 1240, 900, and 600 px; a deviation is fixed or approved by the owner.

## Capabilities

### New Capabilities

None. The redesign changes the existing Observability behavior; no new capability is justified.

### Modified Capabilities

- `observability`: the primary information architecture, the failure-detail content (bounded and
  redacted instead of metadata-only), grouped failures and plugin attribution, the installed-plugin
  list and its not-instrumented state, and the range set (adding All).

## Impact

- `packages/plugin-observability/src/host/records.ts`, `report.ts`, `aggregate.ts`, `reader.ts`,
  `index.ts` and their tests: extract the error message, a redacted arguments excerpt, and duration;
  build failure groups and plugin rows; accept `range=all`; read the optional `configEditor` list.
- `packages/plugin-observability/src/client/**`: a new shell with two tabs, the Plugins table, the
  Errors master-detail view, shared detail/trace primitives, the More menu, locale strings, CSS; the old
  plugin cards and flat failure list are deleted, the remaining legacy views keep working.
- `openspec/specs/observability/spec.md`: modified requirements and scenarios for the new view,
  failure detail, grouping, plugin coverage, ranges, and blind spots.
- `packages/plugin-observability/test/**`: new extraction/redaction/grouping/plugin-list/client tests;
  existing tests that assert the removed cards or the “no text” rule are updated, not deleted blindly.
- `docs/plugins.md` and the plugin README description if the user-facing behavior summary changes.
- No new dependency, no new persisted file, no change to the report path, and no change to the legacy
  episode/hypothesis calculations.
