# Spec Delta

## MODIFIED Requirements

### Requirement: Read-only workflow surface

The plugin SHALL contribute one `Workflows` view to the current conversation. The view SHALL present
a workflow overview first and the session's runs second: the overview SHALL group the installed
definitions by trigger kind and SHALL show the read-only trigger bindings, the session's firing
counts, and each workflow's run counts; the view MUST NOT present the editor, the receipts, or any
authoring control. When the right-sidebar services are available the plugin SHALL also contribute
one `Workflow design` page that presents the workflow rail, the editor canvas, the building blocks,
the inspector, and a secondary `Diagnostics` disclosure holding the trigger catalog and the
receipts. The observability surface — the view, the workflow evaluation history, the session
journal, the shadow trigger catalog, the run projection, the design page's diagnostic sections, and
the read health and API — MUST NOT steer, inject context, block a tool, block a turn, or execute a
workflow, and MUST write only under `.dsh/workflows/`. The same plugin MAY host the workflow engine:
every engine steer, tool call, or turn refusal MUST originate from a stored definition step that is
`own` (or a declared `defer` that only reads a legacy record), or from the plugin's own
close-preparation protocol for an owned `turn.stopping` definition when no stored run exists yet,
and MUST NOT be caused by a shadow trigger. Run-owned steers and refusals MUST be recorded in the
run store. Close-preparation diagnostics emitted before any run exists — the passive pending
readiness diagnostic and the single terminal 30-second timeout warning — MUST be recorded in the
bounded session journal with their session and turn identity and MUST NOT create a run, approval,
`PASS`, or `VIOLATION`. Disabling the `dsh-studio-workflows` row removes the view, the design page,
the recorder, and the engine together. The view MUST remain usable while the agent is running.

#### Scenario: A turn closes unchanged

- **WHEN** only shadow triggers are active, no owned definition has an open step for the turn, and a
  root turn runs and closes
- **THEN** no new steering, injection, tool decision, or turn refusal is attributable to the plugin

#### Scenario: The view is available during work

- **WHEN** the agent is running a turn in the session
- **THEN** the Workflows view opens and shows the overview and the runs already observed in that session

#### Scenario: Owned definition may refuse a close

- **WHEN** an active stored definition owns a `blockTurnClose` step for a root agent and its evidence
  is missing
- **THEN** the workflow engine may refuse the close, records the refusal in the run, and steers the
  open step

#### Scenario: Shadow trigger never acts

- **WHEN** a shadow trigger matches an event
- **THEN** no action, tool call, steer, or refusal follows, and the evaluation recorded beside that
  event says `would-fire`

#### Scenario: Cold close reports a pending owned preparation without a run

- **WHEN** only shadow triggers match an unprocessed significant event, an owned `turn.stopping`
  definition is registered for the close preparation, and no stored run or open step exists yet
- **THEN** the engine may return its passive pending readiness diagnostic, or the single terminal
  warning after the 30-second deadline, for the live root turn
- **AND** that diagnostic is recorded in the bounded session journal as close-preparation
  diagnostics, creates no run, approval, `PASS`, or `VIOLATION`, and no shadow trigger is reported
  as acting

#### Scenario: Runs lead the view

- **WHEN** the session has recorded runs and trigger evaluations
- **THEN** the workflow overview is rendered before the run list, and no editor, receipt, or
  authoring control appears in the session view

#### Scenario: Authoring lives on the design page

- **WHEN** the user wants to view or edit a definition, the trigger catalog, or the receipts
- **THEN** the workflow rail, the editor, and the `Diagnostics` disclosure are available on the
  `Workflow design` page and not in the session view

#### Scenario: Diagnostics is not the default surface

- **WHEN** the design page opens
- **THEN** the trigger catalog and the receipts are reachable from the `Diagnostics` disclosure and
  the default surface is the workbench

### Requirement: Trigger evaluation reason

For every observed event the plugin SHALL evaluate each trigger and record a matched flag and reason subject to bounded diagnostic compaction. Shadow matches MUST use `would-fire` and execute no action. Shadow non-matches MUST use `event-mismatch`, `filter-mismatch`, `dedupe`, `disabled`, `not-ready`, `not-applicable`, `condition-false` or `error`. Active evaluations MAY additionally use `run-created` and `run-suppressed`.

#### Scenario: Matched shadow trigger records would-fire

- **WHEN** a shadow trigger matches an event
- **THEN** the evaluation says `would-fire` and no action, tool, or steer executes

#### Scenario: Filter mismatch is explained

- **WHEN** a file event for a path outside the OpenSpec change tree reaches the trigger
- **THEN** the evaluation says `filter-mismatch`, the journal names the rejected path, and the filter is shown with it

#### Scenario: Duplicate is explained

- **WHEN** the same file event is observed twice inside the debounce window
- **THEN** the second evaluation says `dedupe` and the journal adds no second row for it

#### Scenario: Active trigger records its run

- **WHEN** an active trigger in an owned definition matches an event
- **THEN** the evaluation records `run-created` and the run id, and the journal links that evaluation to the run

#### Scenario: Inapplicable trigger records not-applicable

- **WHEN** an applicability predicate rejects an active trigger for a session or turn
- **THEN** the evaluation records `not-applicable` and the engine creates no run

#### Scenario: Workflow history remains scoped and complete for retained evaluations

- **WHEN** the user selects a definition with recorded trigger evaluations
- **THEN** the workflow page renders every retained `definition:<id>` evaluation for that definition with its event time, matched state, reason and available detail
- **AND** it excludes other trigger IDs and does not duplicate an evaluation in a second table

#### Scenario: Only an actual run identity creates a link

- **WHEN** a workflow history contains evaluations with and without run IDs
- **THEN** only evaluations carrying a run ID render a run link
- **AND** `would-fire`, `run-suppressed` and `not-applicable` evaluations without a run retain their recorded reason and available detail without a link

#### Scenario: Synthetic close retry is explained

- **WHEN** a Workflows-owned pending-close continuation repeats an unchanged active close trigger
- **THEN** the evaluation history records `dedupe` for that attempt without reporting a newly created run

### Requirement: Session event journal

The plugin SHALL append one bounded record per observed event to `.dsh/workflows/events/<sessionId>.jsonl` with the time, session, turn, event kind, a short subject and a redacted bounded payload. Each serialized record MUST fit within 4,096 UTF-8 bytes. The journal SHALL rotate per session and retain at most 30 days or 50 MB per workspace. Pruning MUST happen on write without blocking the turn.

#### Scenario: An event is recorded

- **WHEN** a tool result settles in a session
- **THEN** one JSONL line carries the tool name, call id, success state, and a truncated payload summary

#### Scenario: Retention prunes old data

- **WHEN** the workspace journal exceeds the configured age or size limit
- **THEN** the oldest session files are removed before the new record is acknowledged

#### Scenario: Trigger-heavy records always fit

- **WHEN** a valid event contains 42 or 76 trigger evaluations whose full or compact representation exceeds the record limit
- **THEN** the journal produces a valid redacted JSON record of at most 4,096 UTF-8 bytes with `truncated: true`
- **AND** record construction does not throw or abort event processing

#### Scenario: Metadata alone is oversized

- **WHEN** an event contains multibyte text, escaped characters or metadata that remains oversized after ordinary summary and subject shrinking
- **THEN** the final record still fits the serialized byte limit
- **AND** the record preserves event identity, call ID and success state wherever they fit and indicates truncation

#### Scenario: Ordinary records remain compatible

- **WHEN** an existing version-one record or a new event fits without compaction
- **THEN** the existing record format, evaluation reasons, event identity and run links remain readable without migration

#### Scenario: Diagnostic limits cannot discard workflow observations

- **WHEN** a trigger-heavy event changes workflow obligations and its journal record requires diagnostic truncation
- **THEN** the engine still applies the required observation and evaluates the applicable triggers
- **AND** diagnostic compaction neither changes durable acceptance nor grants gate authority

### Requirement: Listener health

The plugin SHALL report, for the requesting session, listener count, last observed event time, journal writability, trigger count, the last listener error and any current close preparation warning. The view SHALL show those facts on one status line with details available on demand and MUST distinguish "no event yet", "trigger did not match", "listener is down" and an unwritable journal.

#### Scenario: Disabled listener is unhealthy

- **WHEN** the event listener is disabled or throws during registration
- **THEN** the status line reports `listener-down` with the error available, and no section claims the session is quiet

#### Scenario: Quiet session is not a failure

- **WHEN** the listener is healthy but no trigger-matched event has occurred
- **THEN** the status line reports `waiting` and the workflow page's evaluation history explains the non-matches

#### Scenario: Successful truncation preserves writability

- **WHEN** a trigger-heavy event is compacted and successfully appended
- **THEN** health reports the observed event and a writable journal
- **AND** diagnostic truncation does not produce a listener failure or `journal-readonly` state

#### Scenario: An append failure is reported

- **WHEN** the journal cannot append a valid bounded record
- **THEN** health reports `journalWritable: false` and a bounded error available through the status details
- **AND** the observed event remains accounted for and the failure does not abort workflow processing

#### Scenario: Journal writability recovers

- **WHEN** a subsequent journal append or writability probe succeeds after a recorded storage failure
- **THEN** health reports restored writability without requiring a plugin reload
- **AND** the status reflects the current listener and session activity

#### Scenario: Preparation timeout is distinct from listener failure

- **WHEN** close preparation reaches its deadline while the listener and journal remain functional
- **THEN** health exposes the affected session's warning without classifying the listener as down or the journal as unwritable

## ADDED Requirements

### Requirement: Deterministic journal diagnostic compaction

The journal SHALL shrink oversized summaries and subjects, remove optional evidence and trim optional timing detail before omitting evaluations. Equivalent repeated evaluations MAY be aggregated with a positive `count`. If further reduction is required, the journal SHALL prioritize run-linked evaluations and errors and retain `truncated: true`, an exact `omittedCount` and a bounded summary of omitted outcomes.

#### Scenario: Equivalent evaluations are aggregated

- **WHEN** repeated evaluations of the same trigger with identical matched state, reason and run identity require compaction
- **THEN** one retained evaluation can represent them with their exact multiplicity
- **AND** different trigger IDs, matched states, reasons or run identities remain distinguishable

#### Scenario: Aggregation alone cannot satisfy the byte limit

- **WHEN** the evaluation list remains oversized after equivalent rows have been aggregated
- **THEN** the journal retains run-linked evaluations first, errors next and remaining evaluations in deterministic order within the available space
- **AND** `omittedCount` equals the number of original evaluations absent from the retained rows, including their multiplicities

#### Scenario: Omitted outcomes remain observable

- **WHEN** the journal omits individual evaluations to fit the record limit
- **THEN** a bounded summary accounts for omitted matched and total evaluations
- **AND** the sum of retained multiplicities and omitted evaluations equals the original evaluation count

#### Scenario: Compaction is deterministic

- **WHEN** the same ordered redacted event and evaluation data are bounded repeatedly with the same byte limit
- **THEN** the retained evaluations, multiplicities, omitted count and outcome summary are identical
- **AND** each resulting record remains within the limit

#### Scenario: A record carries many distinct run links

- **WHEN** a record contains more distinct run-linked evaluations than can fit within 4,096 bytes
- **THEN** every retained run link preserves its exact identity and omitted evaluations are explicitly counted
- **AND** the journal does not merge different run IDs or manufacture a replacement link

### Requirement: Aggregated evaluation history and counters

The Host API and Workflows view SHALL account for evaluation multiplicity, treating absent `count` as one. They SHALL expose omitted diagnostics separately, preserve retained run links and distinguish complete counts from totals whose per-definition attribution is incomplete. Aggregation and omissions MUST NOT create fictitious firings or run identities.

#### Scenario: Aggregated matches contribute their full count

- **WHEN** a definition has a retained matched evaluation with `count` equal to five and two ordinary non-matching evaluations
- **THEN** its Host counters report five matches out of seven evaluations
- **AND** the overview and workflow history show consistent counts and the aggregated row's multiplicity

#### Scenario: Omitted details affect attribution

- **WHEN** a compacted record contains omitted evaluations whose individual trigger IDs are unavailable
- **THEN** the API and view expose the omitted count and identify affected per-definition totals as incomplete
- **AND** unattributed outcomes are not assigned to a definition or counted again as retained evaluations

#### Scenario: An aggregated evaluation retains a diagnostic link

- **WHEN** an aggregated evaluation carrying a run ID is displayed in a definition's history
- **THEN** the row shows its multiplicity and links to that exact run once
- **AND** a summary of omitted evaluations does not create an additional run link

#### Scenario: A matched evaluation survives only in the summary

- **WHEN** all individually retained evaluations are non-matches but the omitted summary contains a match
- **THEN** the session's matched-event status reflects the recorded match without attributing it to an unknown trigger

#### Scenario: Earlier records remain usable

- **WHEN** a session contains both ordinary historical records and records with aggregation or omission fields
- **THEN** the API and overview count ordinary evaluations once, preserve their original links and render the new diagnostic information without rewriting history

### Requirement: Visible close preparation timeout warning

The plugin SHALL expose a bounded, session-scoped warning when unresolved close preparation reaches 30 seconds. The journal, Workflows view and listener health details SHALL identify the affected turn, preparation phase, elapsed duration, processed and total changes, queue wait and termination reason. The warning MUST NOT represent a review verdict, approval or completed obligation.

#### Scenario: Timeout during review preparation

- **WHEN** close preparation expires while evaluating a subset of 18 involved changes
- **THEN** the affected session's journal and view show the phase, duration, processed count, total of 18, queue wait and termination reason
- **AND** the health details identify the same timeout and explain that mandatory work remains outstanding

#### Scenario: Timeout warning survives a synthetic retry

- **WHEN** the timeout warning causes another model step and an unchanged close attempt follows
- **THEN** the view retains the original timeout diagnostic without presenting another preparation cycle or a new review verdict
- **AND** the retry remains distinguishable from a successful approval

#### Scenario: Recovery preserves the diagnostic history

- **WHEN** meaningful activity restores current close preparation without a plugin reload
- **THEN** the current health details reflect recovery and the historical timeout remains inspectable in the retained journal
- **AND** no unrelated session inherits the warning

#### Scenario: Timeout occurs while the journal is unwritable

- **WHEN** the timeout diagnostic cannot be appended because of a storage failure
- **THEN** the Host exposes the warning and the actual writability failure through the available health and view surfaces
- **AND** the missing journal write cannot suppress the timeout outcome or be reported as a successful append

### Requirement: Blocking-ticket close-timeout diagnostics

The timeout warning, health details, API and view SHALL render one actual 30-second deadline. They SHALL identify the oldest incomplete significant record ticket holding `record-wait`, with its event kind and age and a bounded redacted identity when available, or state explicitly that none is attributable. The warning MUST NOT tell the model to call tools or retry closing.

#### Scenario: Timeout names the blocking record ticket

- **WHEN** close preparation reaches the deadline in `record-wait` while a significant record ticket remains incomplete
- **THEN** the timeout warning, health details, API and view name the oldest incomplete ticket's event kind and age, with only a bounded redacted identity when available
- **AND** when no incomplete ticket can be attributed, the warning states that explicitly rather than inventing an identifier

#### Scenario: Timeout wording matches the actual deadline

- **WHEN** the configured 30-second close-preparation deadline is rendered in the warning, health details and API
- **THEN** every surface reports the same 30-second value and never pairs `30s` with `120 seconds`
- **AND** the timeout text remains diagnostic and does not instruct a model tool call or close retry
