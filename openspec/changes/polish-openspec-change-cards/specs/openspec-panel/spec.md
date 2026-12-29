# Spec Delta

## MODIFIED Requirements

### Requirement: Change list is the default view

Opening the panel SHALL show the requesting session's workspace header with Explore and Propose
actions and counted Changes, Specs and Archive segments. Changes SHALL be selected on first open and
list every CLI-reported active change, unfinished first. Active rows SHALL appear as soon as ready.
Missing Specs and Archive totals SHALL load independently and display `…` until known.

#### Scenario: Default view lists changes

- **WHEN** the workspace reports three active changes and the panel opens
- **THEN** three rows appear in the Changes segment with no click before them

#### Scenario: Header offers the next step

- **WHEN** the root view renders
- **THEN** the header shows Explore and Propose actions beside the workspace summary, and each one fills the composer draft without submitting

#### Scenario: Row carries the decision facts

- **WHEN** an active change has 4 of 12 tasks done and carries a proposal and a design
- **THEN** its row shows the name, `33%` in its numeric gutter, the artifact navigation, a two-line purpose, when it was last modified, and no commit fact or status label

#### Scenario: Unfinished first

- **WHEN** the workspace reports one complete and two unfinished changes
- **THEN** the two unfinished rows come first

#### Scenario: Empty change list still answers

- **WHEN** the workspace reports no active changes
- **THEN** the segment shows both next-step actions and loads the archived-change and capability totals and the three most recently archived changes, or all available if fewer than three exist

#### Scenario: Counted segments

- **WHEN** the workspace reports two active changes, nineteen capabilities and thirty-four archived changes
- **THEN** the segments read Changes 2, Specs 19 and Archive 34

#### Scenario: Totals arrive with the first list

- **WHEN** Changes opens and the active rows are ready
- **THEN** the rows, workspace summary and known totals appear immediately, with `…` for each unknown total
- **AND** missing totals resolve without opening Specs or Archive, and a confirmed empty family displays `0`

#### Scenario: Cold Changes reads only the active family before paint

- **WHEN** Changes opens without a reusable snapshot
- **THEN** one `openspec list --json` supplies active membership, status and task counts, and only active rows need file facts before paint
- **AND** the first active rows do not wait for `list --all`, `list --specs`, a Git log or an archive walk

#### Scenario: An archive count does not load archive cards

- **WHEN** a nonempty Changes view needs the Archive total
- **THEN** the archived rows reported by `list --all --json` supply the count without loading their cards
- **AND** opening Archive loads the cards for those rows

### Requirement: Change status, summary, and provenance

Each active change row SHALL show a completion percentage, a Why purpose clamped to two lines, and
the last-modified time, without a derived status word or dot. With no tasks written it SHALL show
`tasks not written yet` beside a `Finish plan` button that fills the finish-the-plan draft without
submitting. The detail header SHALL show progress, purpose, updated time and commit; active headers
render no derived status tag while archived headers keep the archived tag and date.

#### Scenario: Planning change

- **WHEN** a change has a proposal but no tasks
- **THEN** its gutter shows a dash, its facts say that tasks are not written yet beside a `Finish plan` button, and clicking the button fills the composer with the finish-the-plan request
- **AND** the row renders no planning status word or status dot

#### Scenario: Ready to apply

- **WHEN** a change has tasks and none is done
- **THEN** its gutter shows `0%`, `Apply` is enabled, and the row renders no status word or status dot

#### Scenario: Applying

- **WHEN** a change has 4 of 12 tasks done
- **THEN** its gutter shows `33%` with `4/12 tasks` in its title, the row renders no status word or status dot, and it draws no progress bar
- **AND** opening the change shows its progress bar without an `applying` or `complete` status tag

#### Scenario: Complete and archived

- **WHEN** a change has all tasks done, and separately when it is archived
- **THEN** the gutter shows `100%` in the success colour, an archived card renders no status row and keeps its date and commit, and neither card renders a status word or status dot
- **AND** an archived detail header keeps its archived tag and archive date

#### Scenario: Provenance lives in the detail header

- **WHEN** a change was last touched by commit `a841fd33`
- **THEN** its active row shows no commit fact and its detail header shows `a841fd33`, the commit date and the subject on demand

#### Scenario: Narrow panel keeps the facts

- **WHEN** the row renders at the narrowest supported width
- **THEN** the gutter, purpose, navigation and actions wrap or stack without horizontal scrolling and without losing a fact

### Requirement: Change card gutter

A change card SHALL render a fixed-width completion gutter separated from the body by a hairline.
The gutter SHALL state the floored percentage of completed tasks over a `tasks` label, or a dash
when no tasks are written; it SHALL expose exact completed/total counts to hover and assistive
technology, with the visible percentage and label hidden from assistive technology. It MUST NOT
render a review count, badge, status dot or tracking bar; it states task completion, not archive
eligibility.

#### Scenario: Counts lead the row

- **WHEN** an active change reports 3 of 12 tasks done
- **THEN** its gutter states `25%` over `tasks`, its title and screen-reader text name `3/12 tasks`, and the body states the name, purpose and navigation

#### Scenario: No tasks written

- **WHEN** an active change has a proposal but no tasks file
- **THEN** the gutter states a dash over `tasks` and the facts row states that no tasks are written beside `Finish plan`

#### Scenario: Readiness from two counts

- **WHEN** an active change has 9 tasks and 6 are checked
- **THEN** the gutter reads `66%` over `tasks` with `6/9 tasks` in its title and shows no review count

#### Scenario: Rounding never reports completion

- **WHEN** a change has 199 of 200 tasks done
- **THEN** its gutter states `99%`, never `100%` before every task is checked

#### Scenario: Fully implemented and reviewed

- **WHEN** every task in a 9-task change is checked
- **THEN** the gutter states `100%` over `tasks` in the success colour and shows no reviewed-by-AI line

#### Scenario: Readiness is not archive eligibility

- **WHEN** every task is checked
- **THEN** the gutter shows `100%`, while archive still requires the ordinary completed-task and Host checks

#### Scenario: No task-review state

- **WHEN** no Workflows review state exists for the change
- **THEN** the gutter always shows the completion percentage over `tasks`

#### Scenario: Uniform facts spacing

- **WHEN** two cards render different task percentages and actions
- **THEN** the gap between any two facts is the same, because no item reserves a fixed column

#### Scenario: Counts track task changes

- **WHEN** a task checkbox changes in `tasks.md`
- **THEN** the gutter shows the new completion percentage without a review status

#### Scenario: No review state

- **WHEN** a change has committed review records under `openspec/changes/<name>/reviews/`
- **THEN** the gutter still shows only the completion percentage and no review status

### Requirement: Change card body

The body of an active change card SHALL state, in order, the name with its last-modified time, the
proposal's Why purpose clamped to two lines, an optional repair row only while tasks are not
written, and one navigation row with artifact entries beside the actions. It MUST NOT render a
status row or dot, and the `tasks` entry MUST omit the repeated total. An archived card SHALL state
the name, time, purpose, artifacts and last commit, with no status row and no actions.

#### Scenario: Purpose stays short

- **WHEN** a proposal's Why runs longer than two lines of the body at the current width
- **THEN** the purpose shows two lines with a trailing ellipsis and the full text on demand

#### Scenario: Navigation row

- **WHEN** an active change carries a proposal, a design, delta spec requirements and tasks
- **THEN** one navigation row lists those artifacts beside the card's actions, the tasks entry has no repeated total, and choosing an entry opens that artifact

#### Scenario: Archived row keeps its history layout

- **WHEN** a card renders an archived change in the `Archive` segment or in the empty-state recents
- **THEN** it uses the same gutter and navigation rows, shows its last commit where the actions sit, renders no status row, and offers no action and no review state

### Requirement: Visual hierarchy and theme conformance

The panel SHALL separate content into visually distinct tiers using the shipped primitives and design
tokens: a page title, grouped section labels, a card surface with a hairline edge for each change and
requirement, semantic progress colours, completion percentages in a numeric gutter on change rows,
and commit icons. It MUST NOT introduce a literal colour, font size, or
spacing value where a design token exists, and every interactive row MUST keep the host focus ring.

#### Scenario: Status colours carry meaning

- **WHEN** a gutter renders an in-progress, complete, or task-less change
- **THEN** its percentage uses the informational, success, or tertiary label token respectively

#### Scenario: Cards separate dense content

- **WHEN** a change list, requirement list, or task list renders
- **THEN** each item is a separate hairline card with its own padding and a heading tier above its supporting facts

#### Scenario: Progress is a count, not a bar

- **WHEN** a change row renders task progress
- **THEN** it states the floored percentage in the gutter and draws no tracking bar on the row

#### Scenario: Narrow width stays readable

- **WHEN** the right sidebar is at its narrowest supported width
- **THEN** a card, its metadata and its controls stay inside the panel without horizontal scrolling

#### Scenario: Theme changes adapt

- **WHEN** the host switches between light and dark appearance
- **THEN** every panel surface, label, edge, and progress colour follows the theme without a panel-specific colour value

#### Scenario: Keyboard focus stays visible

- **WHEN** the user reaches a row or action by keyboard
- **THEN** the host focus ring is visible and the row activates with Enter or Space
