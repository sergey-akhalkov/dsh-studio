# Spec Delta

## REMOVED Requirements

### Requirement: The view is a dashboard, not a log browser

**Reason**: The default dashboard is replaced by a plugin health table and an exception inbox; the
aggregate charts move behind a More menu.

**Migration**: Use the new “The view is a plugin health board and issue inbox” requirement for the
primary view and the modified “The view is organized around product questions” requirement for the
legacy analytics.

### Requirement: Trace detail is collapsed and metadata-only

**Reason**: The failure detail now shows a bounded, redacted message and arguments excerpt plus a
recorded event trace; the metadata-only rule is obsolete.

**Migration**: Use the new “Failure detail is bounded and redacted” requirement. Message text and
arguments are redacted before they enter the report.

## MODIFIED Requirements

### Requirement: The view is organized around product questions

The legacy analytics SHALL remain available under a More menu: Dashboard (the former Overview),
Episodes (the former Tasks), and Hypotheses. The Dashboard SHALL keep the data-sufficiency verdict,
four outcome tiles (quality, cost, speed, autonomy), token mix, activity, and plugin scorecards. The
verdict MUST NOT be healthy when the sample is insufficient or a metric's coverage is unknown.

#### Scenario: Sub-views

- **WHEN** the More menu is opened
- **THEN** Dashboard, Episodes, and Hypotheses are selectable without leaving the view, and the primary
  Plugins and Errors tabs stay available

#### Scenario: Thin data

- **WHEN** the window holds fewer episodes than the configured minimum
- **THEN** the Dashboard verdict reads insufficient data and does not read healthy

#### Scenario: Four outcome tiles

- **WHEN** the Dashboard renders
- **THEN** it shows quality, cost, speed, and autonomy, each with its sample size and a p50 or p90 value

#### Scenario: Low activity

- **WHEN** the window holds one episode and no failures
- **THEN** the Dashboard still renders and does not claim health

#### Scenario: Failure access

- **WHEN** the Dashboard's failure count is activated
- **THEN** the Errors tab opens; the Dashboard does not expand a flat failure list

#### Scenario: Silent rows stay compact

- **WHEN** several signals are silent
- **THEN** the Plugins tab shows them in a compact group with their trigger and they do not displace the
  observed plugins

### Requirement: Failures are listed with severity and context

Every failed or cut record in the window SHALL appear in grouped exceptions, independent of the
configured plugin rows and of the per-row trace cap. A group SHALL carry its owner, severity, error
identity, event count, session count, recovered count, first and last seen, and the latest occurrence.
Turn cuts and failures without an owner SHALL be distinguishable. Counts SHALL cover the whole window
even when the rendered groups are bounded.

#### Scenario: Tool failures listed

- **WHEN** a window holds 22 failed tool results across `edit`, `write`, `read`, and `delegate`
- **THEN** the Errors tab lists their grouped exceptions, whose event counts sum to 22, each group
  naming its tool and recorded error identity rather than one opaque total

#### Scenario: Repeated tool failure grouped

- **WHEN** the same tool fails four times with the same error name and code in two sessions
- **THEN** the Errors tab shows one group carrying four events and two sessions, with the newest
  occurrence available

#### Scenario: Distinct identities stay separate

- **WHEN** two failures share a tool but carry different error codes
- **THEN** they appear as two groups

#### Scenario: Severity classes are distinct

- **WHEN** a turn ended with reason `error`
- **THEN** its group is a turn failure, separate from the window's tool failures

#### Scenario: A cut turn is visible without an error result

- **WHEN** a turn ended with `max-tokens` or `interrupted`
- **THEN** it appears as a turn cut group, and the error headline does not count it as an error

#### Scenario: Recovered tool failure

- **WHEN** every event in a tool-failure group belongs to turns that ended `completed`
- **THEN** the group states that it is fully recovered and alone does not make the window need attention

#### Scenario: Unrecovered tool failure

- **WHEN** at least one event in a group belongs to a turn that ended otherwise, is still open, or has no
  closer
- **THEN** the group is not recovered and the window needs attention for it

#### Scenario: Unattributed failure

- **WHEN** a failed built-in tool has no configured owner
- **THEN** the group is listed as not owned by a plugin and is never counted as a plugin failure

#### Scenario: Bounded list, complete counts

- **WHEN** the window holds more groups than the rendered bound
- **THEN** the counts still cover every group and the list states that it shows the newest entries

#### Scenario: No failure text

- **WHEN** a failure's raw message or arguments contain secret-like text
- **THEN** the group and its copy output show the redacted excerpt and contain no secret value

### Requirement: Ranges and buckets are fixed

The view SHALL offer the ranges `session`, `day`, `week`, `month`, and `all`. The session range SHALL be
a time-based timeline over the session's episodes and MUST NOT use the session's turns as buckets. The
day, week, and month ranges SHALL use 24 hourly, 7 daily, and 30 daily buckets. The all range SHALL cover
every session in scope, SHALL use 30 equal buckets for the legacy charts, and SHALL have no previous
window baseline. Events that belong to no turn SHALL remain in the timeline rather than being dropped. A
range SHALL cover every session in the workspace whose events fall inside the window, including subagent
child sessions.

#### Scenario: Week range

- **WHEN** the week range is selected
- **THEN** the view renders seven daily buckets

#### Scenario: All sessions

- **WHEN** the all range is selected
- **THEN** every session in scope is read, the legacy charts render 30 equal buckets over the whole
  window, and the report states that it has no baseline

#### Scenario: Subagent work counted

- **WHEN** a parent session started subagent sessions in the window
- **THEN** their events count toward the same rows

#### Scenario: Session range includes descendants

- **WHEN** the session range is selected for a session that started child sessions
- **THEN** the child sessions' events, tokens, and outcomes are included in the session report

#### Scenario: Command outside a turn

- **WHEN** a session records a command that no turn wraps
- **THEN** the command appears in the session timeline and in the session total

#### Scenario: Session timeline

- **WHEN** the session range is selected
- **THEN** the view draws the session against time rather than one bucket per turn

#### Scenario: Turn buckets are not used

- **WHEN** a session holds several turns
- **THEN** the session range does not render one bar per turn

### Requirement: Nothing is persisted

Aggregates SHALL be computed on demand. The system MUST NOT write its own files: any caching is in
memory, keyed by session identity and modification time, and MUST NOT survive a Host restart.

#### Scenario: Restart recomputes

- **WHEN** the Host restarts and the view is opened again
- **THEN** the same numbers are recomputed from the sessions and no cache file exists

#### Scenario: Unchanged session not re-read

- **WHEN** the same range is requested twice and no session changed
- **THEN** the second request is answered from the in-memory aggregate

#### Scenario: Excerpts are recomputed

- **WHEN** a report carrying messages, arguments excerpts, or traces is produced
- **THEN** those values are read from the existing session logs on demand and no second log or cache
  file is written

#### Scenario: Previous-window baseline

- **WHEN** a comparison needs the previous equal window
- **THEN** the report computes it from the sessions and writes no file

#### Scenario: Baseline cache

- **WHEN** the previous window is unchanged between two requests
- **THEN** its aggregate is reused from the in-memory cache and no persisted store appears

### Requirement: Blind spots are stated in the view

The view SHALL name what it cannot observe: whether a model complied with a prompted rule, UI rendering
effects, a plugin failure that leaves no registered tool, prompt section, or skill, whether a human
accepted the result, the configuration or version active in a past session, and the absence of a
recorded JavaScript stack for a tool failure. It SHALL state that a plugin with no signal row is not
instrumented, that a comparison is an association rather than causal proof, and that the trace is the
recorded event sequence. It MUST NOT claim that prompt-only guidance is unobservable, because its
delivery is checked; compliance is what remains unknowable.

#### Scenario: Blind spots visible

- **WHEN** the view is opened
- **THEN** it names the unobservable categories rather than implying complete coverage

#### Scenario: Delivery is not compliance

- **WHEN** a guidance contribution is reported mounted
- **THEN** the blind spots still state that compliance with its text is not observable

#### Scenario: Stack not recorded

- **WHEN** a tool failure is opened or a fix session is drafted
- **THEN** the view states that no JavaScript stack was recorded and presents the event trace instead

#### Scenario: Not instrumented is not healthy

- **WHEN** an installed plugin has no configured signal row
- **THEN** the view states that its work cannot be observed here and does not call it healthy

#### Scenario: Association is not proof

- **WHEN** a plugin comparison is shown
- **THEN** the blind spots state that the comparison is an association, not causal proof

#### Scenario: Acceptance is not recorded

- **WHEN** an episode is marked completed
- **THEN** the blind spots state that whether the human accepted the result is not recorded

#### Scenario: Configuration history is not recorded

- **WHEN** a past session is compared with the current one
- **THEN** the blind spots state that the configuration and version active in that session are not recorded

## ADDED Requirements

### Requirement: The view is a plugin health board and issue inbox

The plugin SHALL register one Conversation view beside Chat and Trajectory. The view SHALL open on
Plugins: a compact table of installed plugins with status, observed activity, errors, and last activity.
Errors SHALL be one tab away. The legacy Dashboard, Episodes, and Hypotheses views SHALL be reachable
under a More menu. Status MUST be written as words, not colour alone, and charts MUST use published theme
tokens without a new client dependency.

#### Scenario: Default tab

- **WHEN** the view is opened
- **THEN** the Plugins table is visible and Errors is one tab away

#### Scenario: Tab appears

- **WHEN** the plugin is installed and a session is open
- **THEN** the view is selectable beside Chat and Trajectory

#### Scenario: Status readable without colour

- **WHEN** a plugin is in the error, silent, not-loaded, not-instrumented, mounted, or not-mounted state
- **THEN** the state is written in words as well as styled

#### Scenario: Failure count opens the inbox

- **WHEN** the plugin table's error count for a plugin is activated
- **THEN** the Errors tab opens filtered to that plugin

#### Scenario: No dashboard gate

- **WHEN** the view is opened
- **THEN** no data-sufficiency verdict or outcome tiles appear before the plugin table; they remain in
  the More menu's Dashboard

### Requirement: Installed plugins are listed with their observation status

The Plugins table SHALL list every installed `@dsh-studio/plugin-*` entry the Host can enumerate, joined
to configured rows, plus every configured row without a matching entry. An installed plugin with no
signal row SHALL read `not instrumented`, never active or healthy. When the enumeration is unavailable,
the installed-only section SHALL be hidden and the view SHALL state the limitation. Guidance rows SHALL
show readiness and no activity counts.

#### Scenario: Observed plugin

- **WHEN** an installed plugin has a configured signal row
- **THEN** its row carries the row status, observed calls, errors, error rate, last error, and last
  activity

#### Scenario: Not instrumented

- **WHEN** an installed plugin has no signal row
- **THEN** it is listed as not instrumented and is not counted as active or healthy

#### Scenario: Configured row without an entry

- **WHEN** a configured row has no matching installed entry
- **THEN** it is still listed, marked as not installed, and keeps its row status

#### Scenario: Enumeration unavailable

- **WHEN** the Host cannot read the installed plugin list
- **THEN** the configured rows are listed and the view states that the installed list is unavailable,
  without inferring that plugins are absent

#### Scenario: Guidance plugin

- **WHEN** a configured guidance row is listed
- **THEN** it shows its readiness and no activity counts

#### Scenario: One row per plugin

- **WHEN** an installed entry matches a configured row
- **THEN** the table shows one joined row, not a duplicate

### Requirement: Failure ownership follows configured signal rows

A failed tool result SHALL belong to the first configured signal row whose predicate matches its tool and
configured argument, if any. A turn failure or turn cut MUST have no plugin owner. A failure with no
matching row SHALL be listed as not owned by a plugin and MUST NOT be attributed to a plugin by tool name
alone.

#### Scenario: Owned tool failure

- **WHEN** a failed tool call's tool matches a configured signal row
- **THEN** the failure group names that plugin as its owner

#### Scenario: Argument-specific row

- **WHEN** a row's predicate matches a tool and an argument value
- **THEN** only failed calls carrying that argument are attributed to it

#### Scenario: Built-in tool

- **WHEN** a failed built-in tool has no configured row
- **THEN** the failure is listed as not owned by a plugin

#### Scenario: Turn failure

- **WHEN** a turn ended with a provider error
- **THEN** the failure has no plugin owner

#### Scenario: Uninstrumented plugin

- **WHEN** a failed tool belongs to an installed plugin with no signal row
- **THEN** the failure is listed as unattributed and the plugin is not blamed

### Requirement: Failure detail is bounded and redacted

The failure detail SHALL show the newest occurrence's message, context, and recorded trace. The message
SHALL be bounded to 2,000 characters and the arguments excerpt to 1,500, and both SHALL be redacted before
rendering. The trace SHALL contain at most eight recorded events and MUST NOT repeat message text. The
detail SHALL state that a JavaScript stack is not recorded. Copy output SHALL use the same redacted
values.

#### Scenario: Message and arguments shown

- **WHEN** a failure group is opened
- **THEN** the detail shows the newest message, session, turn, step, tool, call, duration, and recovered
  state, plus the arguments excerpt when the log has one

#### Scenario: Secret-like values redacted

- **WHEN** the message or arguments carry a token, secret, password, key, credential, authorization, or
  cookie value
- **THEN** the value is masked in the rendered detail, the report payload, and the copy output

#### Scenario: Bounds enforced

- **WHEN** the message or arguments exceed their bound
- **THEN** the value is truncated to the bound, ends with an ellipsis, and the detail states that the
  excerpt is truncated

#### Scenario: Trace window

- **WHEN** a failure group is opened
- **THEN** the trace shows at most eight recorded events around the failure, ordered by time, with the
  failed event marked, and no message text

#### Scenario: Stack absent

- **WHEN** a tool failure is opened
- **THEN** the detail states that no JavaScript stack was recorded and offers the recorded trace instead

#### Scenario: No call record

- **WHEN** a failure has no matching tool call or arguments in the log
- **THEN** the detail omits the arguments excerpt and the duration instead of inventing them
