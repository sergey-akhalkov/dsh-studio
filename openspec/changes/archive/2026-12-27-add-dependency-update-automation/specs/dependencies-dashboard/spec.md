# Spec Delta

## ADDED Requirements

### Requirement: Shared read-only dependency check

The Host SHALL expose the existing inventory check as a reusable read-only contract that takes a checkout
root, an inventory document, and the bounded budget, and returns the existing per-row outcome. The dashboard
SHALL keep its installed-inventory list route and its read-only behavior. The shared check MUST write nothing,
install nothing, and keep the existing request, redirect, and deadline bounds.

#### Scenario: The dashboard is unchanged

- **WHEN** the dashboard reads its list route after the extraction
- **THEN** it renders the installed inventory and the same row states as before

#### Scenario: The job checks the target checkout

- **WHEN** the dependency job passes the fetched target checkout and its inventory
- **THEN** the check evaluates those rows and writes nothing to the checkout

#### Scenario: A source failure is reported per row

- **WHEN** one release source cannot be reached
- **THEN** only the rows that depend on it report `could-not-check` and the others keep their states

### Requirement: Inventory read at a checkout root

The shared check SHALL read the inventory from the checkout root it is given rather than from the installed
bundle, and SHALL report the checked checkout's owning documents. A missing or unreadable inventory SHALL fail
the check with a remedy instead of producing empty rows.

#### Scenario: Target inventory wins

- **WHEN** the installed bundle and the target checkout carry different inventory pins
- **THEN** the check reports the target checkout's pins

#### Scenario: Missing inventory

- **WHEN** the given checkout has no readable inventory
- **THEN** the check fails with one remedy and produces no row state
