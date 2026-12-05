# Design

## Context

See `proposal.md` for motivation and the spec delta for the behavior contract. The current host reads
every session log in the window through `sessionQuery`, folds each event into a neutral `TraceRecord`,
and builds one report used by four sub-views. The report route is read-only and same-origin. The client
is a single 4,290-line `index.tsx` with the tabs, charts, cards, and CSS in one file.

Constraints that shape the approach:

- The session log already contains the tool result message and the raw tool arguments. The report
  currently drops both by design; no second source exists.
- The report must stay one route and one payload; the legacy views consume the same object.
- The installed plugin set is not in the session log. `configEditor.entries()` exposes live profile
  entries, but it is an optional service and its entry shape is not part of the plugin's public
  contract. The design treats it as best effort.
- The client cannot add a charting dependency and must use the published theme tokens.
- Nothing may be persisted; a Host restart recomputes.

## Goals / Non-Goals

**Goals:**

- Add the two-tab shell and the two new views without removing the legacy analytics.
- Compute exception groups and plugin rows from the records the report already reads; no extra
  session reads for the common case.
- Keep the new report fields additive so the legacy views and their tests keep working.
- Make the new detail useful without a stack: message, context, arguments, and the recorded trace.
- Keep secrets out of the report payload and the clipboard.

**Non-Goals:**

- A new error store, a database, or Sentry integration.
- JavaScript stack capture or source maps.
- Rewriting the episode, hypothesis, token, or process calculations.
- Restyling the legacy views beyond the shell's navigation and the shared range control.
- A separate client bundle, a new plugin package, or a new runtime dependency.
- Per-plugin routes or streaming report updates.

## Decisions

### D1. Two primary tabs with a More menu, not six tabs

The shell renders `Plugins` and `Errors` as tabs and puts `Dashboard`, `Episodes`, and `Hypotheses` in
a menu. The legacy components are reused as the menu's panel content. This keeps the user's chosen
first screen while preserving the analytics.

Alternatives: six tabs (the visual clutter the change exists to remove); deleting the analytics
(destroys working behavior and a large spec surface); a second view registration (two Observability
entries, duplicate report reads).

### D2. Extend the neutral record, not the client

The host extracts the failure message, a redacted arguments excerpt, and the call duration during
`extractRecords`; the client receives already-bounded values. Redaction and bounds therefore apply to
the report payload, not only to the rendered DOM.

Alternatives: raw text in the report with client-side redaction (raw secrets cross the wire and may be
cached by the browser); a second report route for details (more round trips and states).

### D3. Group by owner, severity, and error identity

The group key is `ownerId ?? 'unowned'` + severity + error name + error code. The message is the newest
occurrence, not part of the key. This gives stable groups without a stack fingerprint.

Alternatives: group by message (unbounded cardinality, messages carry paths and values); group across
owners (the user's first axis is the plugin); one row per event (the current flat list).

### D4. Ownership comes from the configured predicates

For a failed tool result, the report finds the first configured signal row whose tool and configured
argument match; otherwise the failure is unattributed. Turn failures and turn cuts have no owner.

Alternatives: infer from the tool name prefix (invents ownership); blame every installed plugin that
registered the tool (a built-in failure would blame a plugin); add an ownership map to the error
records (the log has no plugin identity).

### D5. Detail is additive and bounded

`FailureGroup.latest` carries the message (2,000 characters), arguments excerpt (1,500), and a trace of
at most eight records. The report limits rendered groups to 100 but keeps whole-window counts. The
trace is derived by slicing the records around the failure index; no extra reads.

Alternatives: full messages (payload size, secrets); a per-group fetch (many routes and loading
states); a stack-like synthetic trace (invented evidence).

### D6. Installed list is best effort and explicit

The host reads `configEditor` through the existing optional-service pattern, selects entries whose
package name starts with `@dsh-studio/plugin-`, and joins them to configured rows by short id. A
configured row without an entry stays in the table; an entry without a row is `not instrumented`. A
missing service sets `pluginListStatus: 'unavailable'` and the view hides the installed-only section
with a sentence.

Alternatives: hard dependency (a missing service would fail the plugin load); configured rows only
(cannot answer “all my plugins”); reading the profile file (a second source of truth about the live
process, and a file read the plugin does not need).

### D7. All range is real, with 30 legacy buckets

`Range` gains `all`; `rangeWindow` returns `{ from: 0, to: now }`, the baseline is absent, and the
legacy series use 30 equal buckets. The new tables do not depend on buckets. The per-session cache and
the 10-second report cache absorb repeat reads; the client shows the existing loading state.

Alternatives: call the month range “All” (misleading); cap at 90 days (fails the explicit request);
build a separate all-time index (new persistence, out of scope).

### D8. One report route, one payload

Both tabs use one response. Tab switches are local; range changes refetch. The route keeps its
`cache-control: no-store`, range validation, and connection rejection.

Alternatives: a route per tab (two loading states and two caches); streaming (no evidence it is needed).

### D9. Split the client by concern

`index.tsx` keeps registration and the shell. New modules own the Plugins table, the Errors tab, the
shared detail/trace primitives, the legacy views, and the locale/CSS. The existing `dsh-obs-*` class
prefix and the theme tokens stay.

Alternatives: one file (the current maintenance problem); a new package (install, identity, and
lockfile churn for no behavioral gain).

### D10. Keep the old status semantics and vocabulary

Signal rows keep `error`, `active`, `silent`, `not loaded`; guidance rows keep readiness; the table
adds `not instrumented` only for installed plugins with no row. `error` still means an unrecovered
failure; recovered-only windows stay healthy in the verdict. This reuses `rowState` and the
needs-attention rule instead of inventing a second health model.

### D11. The trace is events, not a stack

The detail labels the trace as recorded events and states that no JavaScript stack exists. “Open in
Trajectory” is the path to the full call. If a future plugin writes a stack into its error message, it
shows as message text, not as a parsed stack.

Alternatives: parse package paths into a pseudo-stack (invented); add capture to every plugin (a
separate change with its own privacy review).

### D12. Legacy failure surfaces are removed, legacy analytics are not

The old plugin cards and the flat failure list are deleted because the new tabs supersede them; the
Dashboard’s failure count links to Errors. The legacy Overview, Episodes, and Hypotheses panels,
including scorecards, process, tokens, and hypotheses, stay unchanged behind More.

Alternatives: keep the flat list (duplicate error surfaces with different semantics); delete the whole
dashboard (data loss and a much larger spec change).

### D13. The approved mockups are the visual contract

The change is not implemented from the prose alone. The two approved mockups are the presentation
contract: their information hierarchy, columns, controls, copy, states, and interaction model must be
reproduced. The spec decides behavior where it speaks; the mockups decide layout and wording. A
deviation is a defect unless the owner explicitly approves it.

Alternatives: treat the mockups as inspiration (the result drifts and the owner cannot recognize the
design); embed screenshots in the repo (duplicates a live file and goes stale); describe every pixel in
the spec (unreadable, and still not the same artifact).

## Mockup fidelity

The implementation is compared against these exact files:

- `.dsh/design/observability-plugins.html` — the Plugins tab: header, range group, verdict strip, tabs,
  search and filter chips, the seven-column table, the expanded plugin detail, exception group rows, the
  occurrence block (message, facts, arguments, trace, actions), and the folded guidance and
  not-instrumented sections.
- `.dsh/design/observability-issues.html` — the Errors tab: the group table, the plugin and scope
  filters, the sort label, the master-detail split, the selected group header, counts strip,
  occurrence strip, latest-occurrence facts, arguments, trace, sessions list, and the stack note.

The comparison is part of acceptance, not a postscript:

1. Open both mockups and the shipped view side by side at 1240 px.
2. Walk every visible region, control, label, status word, and state; tick it in the task's checklist.
3. Repeat at 900 px and 600 px for the wrapping and stacking behavior.
4. Record every difference with a screenshot or a sentence, and either fix it or get the owner's
   approval to keep it.
5. A mockup's illustrative data (plugin names, counts, error codes) is not a fixture; the real profile
   data replaces it. The layout, wording, and behavior are the contract.

The mockups are owner-open files under `.dsh/design/`, not shipped assets. They are referenced here so
the reviewer and the implementer open the same artifacts the owner approved.

## Risks / Trade-offs

- **Identity-only grouping can merge different bugs** → the newest message and the trace are the
  disambiguator; the view states that no stack exists; a future stack capture can refine the key.
- **`configEditor` entry shape may differ from the assumed `options.name`** → read defensively, fall
  back to configured rows, and set `pluginListStatus: 'unavailable'`; a test fixtures the fallback.
- **All range can be slow on a large history** → per-session cache, 10-second report cache, loading
  state, and a measured follow-up if the first report exceeds the interactive budget; no persistence.
- **Redaction is heuristic** → mask by key and common token patterns, never claim the message is
  secret-free, and keep the raw value out of the payload and clipboard. The log remains the source of
  truth.
- **Recovered means the turn completed, not that the operation was retried** → the UI copy and the
  group label say “recovered” with the existing semantics; the trace shows any observed follow-up but
  does not claim causality.
- **Two visual languages in one view** (new tabs beside the legacy dashboard) → the More menu isolates
  the legacy views; a later change can retire them once the owner confirms they are unused.
- **Client split increases the number of files and tests** → each module is small and behavior-tested;
  the route contract and the class prefix stay stable.

## Migration Plan

1. Land the host additions first (records, groups, plugin rows, range `all`) behind additive report
   fields; the legacy client keeps rendering.
2. Add the new shell with Plugins and Errors; keep the legacy views mounted under More.
3. Remove the old plugin cards and flat failure list; point the Dashboard failure count at Errors.
4. Update the docs and the plugin description; regenerate no generated files (no patch row change), then
   build the client.
5. Rollback: a version downgrade restores the previous plugin; no persisted data or schema migration is
   involved, so the downgrade is safe. The report path and payload stay backward compatible for the
   duration of the change.

## Open Questions

None that change the approach. The exact `configEditor` entry property is verified during task 1; the
fallback path is required either way. The interactive budget for All is measured during task 3; if it is
exceeded, the task adds a session cap only with a spec change, not silently.
