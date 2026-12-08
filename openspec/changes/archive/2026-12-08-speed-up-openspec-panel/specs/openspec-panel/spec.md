## ADDED Requirements

### Requirement: Snapshot paint

The panel SHALL paint the rows it last read for a view before a new read returns, and MUST mark that
paint with the refreshing indicator. The new read MUST replace the painted rows, including with the
error state when it fails. A paint MUST never be the only read: every open, refresh, and observed
file change still runs its read. The loading line still shows when the page load has no successful
snapshot for the view.

#### Scenario: Reopening the panel paints at once

- **WHEN** the panel was opened earlier in the page load and its change list was read
- **THEN** reopening the panel renders those rows with the refreshing indicator before the new read
  returns, and the new read then replaces them

#### Scenario: A fresh view has nothing to paint

- **WHEN** the page load has never read the change list and the panel opens
- **THEN** the panel shows the loading line exactly as it does today

#### Scenario: A watched file change reads fresh

- **WHEN** an observed proposal, design, tasks, or delta spec file of an active row changes
- **THEN** the triggered read bypasses every stored snapshot and the painted rows are replaced by
  its result

#### Scenario: A router read inside the window reuses the last result

- **WHEN** a second read of the same view arrives without `fresh=1` and the stored result is younger
  than the snapshot window
- **THEN** the host answers from the stored result and runs no OpenSpec CLI call

#### Scenario: The archive action clears the snapshot

- **WHEN** an archive completes for a workspace
- **THEN** the next read of that workspace passes no stored result and runs a fresh read
