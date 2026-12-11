# Spec Delta

## MODIFIED Requirements

### Requirement: Live apply of a linked package

A rebuild SHALL reach the running Harness without a release, install, or Desktop relaunch. The Client half MUST reach an open page through the Web transport without navigation. The command SHALL defer Host recomposition while it observes a live review in its checkout, then apply the latest pending Host output once in place. It SHALL restart only its own host child if the trigger cannot be written and a fresh check finds no live review.

#### Scenario: Client half swaps without navigation

- **WHEN** a Client source edit rewrites the linked package's Client bundle
- **THEN** the open page replaces the plugin bundle without a reload, and page state outside that plugin
  survives

#### Scenario: Host half applies in place

- **WHEN** a Host source edit rewrites the linked package's Host entry and no review is live in the checkout
- **THEN** the running Host re-applies the changed plugin through a profile recomposition, the session
  survives, and the command reports no restart

#### Scenario: Failed replacement stays inactive

- **WHEN** a rebuilt plugin fails to import or start
- **THEN** the plugin stays inactive until a later rebuild succeeds, the host and the watcher keep
  running, and the next recomposition after the repair starts it again

#### Scenario: Concurrent reviews defer one Host update

- **WHEN** Host rebuilds arrive while any `task-review`, `spec-review`, or `integration-review` in the checkout is `running` or `blocked`, including in another session
- **THEN** the command reports deferral, writes no rebuild trigger, and neither replaces the Host module through a managed watch nor restarts its host child

#### Scenario: Mixed rebuild preserves Client feedback

- **WHEN** a rebuild changes both halves during a live review in setup or single-plugin mode
- **THEN** the open page receives the Client update without navigation while the running Host continues to serve the previous Host behavior

#### Scenario: Quiet checkout drains the latest Host output

- **WHEN** the last live review leaves `running` or `blocked` after several rebuilds and no further artifact changes
- **THEN** the command automatically triggers one recomposition using the latest Host output and reports the apply

#### Scenario: Other workflow activity permits immediate apply

- **WHEN** a Host rebuild occurs and the checkout has no runs directory, or its only records are unrelated workflows such as `verify`, foreign-workspace runs, or reviews marked `completed`, `failed`, `cancelled`, or `interrupted`
- **THEN** the command follows its normal in-place apply path

#### Scenario: Review state cannot be read

- **WHEN** a Host update is pending and the command cannot determine review activity from an existing run file or directory
- **THEN** it reports the read problem, retains the update, and retries without triggering recomposition or restarting the host child

#### Scenario: Review starts before restart fallback

- **WHEN** the recomposition trigger cannot be written and a fresh check finds a live review
- **THEN** the command retains the pending Host update and defers the owned-child restart while that review is live
