# Spec Delta

## REMOVED Requirements

### Requirement: Live apply of a linked package

**Reason**: Host rebuilds no longer consult Workflows review runs; there is no live review runtime to defer around.

**Migration**: Apply the latest Host output in place on the next rebuild; restart only the dev host's own child when the recomposition trigger cannot be written.

## ADDED Requirements

### Requirement: Live apply without review deferral

A rebuild SHALL reach the running Harness without a release, install or Desktop relaunch. The Client
half MUST reach an open page through the Web transport without navigation. The Host half SHALL
apply the latest pending output once in place. The command SHALL restart only its own host child
when the recomposition trigger cannot be written.

#### Scenario: Client half swaps without navigation

- **WHEN** a Client source edit rewrites the linked package's Client bundle
- **THEN** the open page replaces the plugin bundle without a reload and page state outside that
  plugin survives

#### Scenario: Host half applies in place

- **WHEN** a Host source edit rewrites the linked package's Host entry
- **THEN** the running Host re-applies the changed plugin through profile recomposition, the session
  survives, and the command reports no restart

#### Scenario: Failed replacement stays inactive

- **WHEN** a rebuilt plugin fails to import or start
- **THEN** the plugin stays inactive until a later rebuild succeeds, the host and watcher keep
  running, and the next recomposition after the repair starts it again

#### Scenario: Stale Workflows files do not defer updates

- **WHEN** a Host rebuild occurs while stale `.dsh/workflows/runs` files exist in the checkout
- **THEN** the command ignores them and follows its normal in-place apply path

#### Scenario: Repeated rebuilds drain the latest output

- **WHEN** several Host rebuilds arrive before the command can apply them
- **THEN** it applies the latest pending Host output once and reports the apply
