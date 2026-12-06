# Spec Delta

## ADDED Requirements

### Requirement: Mockup capture in the change intake

Changes that have an owner-approved design mockup SHALL record it in the intake interface draft as `mockup: <path>`, copy it into `openspec/changes/<name>/mockups/` at the spec step, add a `mockups/README.md` comparison checklist, cite it in the proposal, design, the Visual contract, and at least one task, and run `pnpm design:mockups:check <name>`. The Visual contract lives in the delta spec, or in `design.md` when the change records `skip_specs: true`. A change that records no mockup SHALL pass the check without a copy.

#### Scenario: Recorded mockup is captured

- **WHEN** the interface draft records `mockup: <path>`
- **THEN** the spec step copies the mockup into the change's `mockups/` directory, writes the README checklist, cites it in the proposal, design, and tasks plus the delta spec Visual contract (or the `design.md` Visual contract for a `skip_specs: true` change), and `pnpm design:mockups:check <name>` passes

#### Scenario: No mockup

- **WHEN** the interface draft records `mockup: none`
- **THEN** the check passes and the change is not required to carry a mockup copy

#### Scenario: Missing copy is refused

- **WHEN** the interface draft records a mockup and the change has no `mockups/README.md` or mockup file
- **THEN** the check refuses and names the missing copy and checklist

#### Scenario: Missing citation or verification is refused

- **WHEN** the mockup copy exists but the proposal, design, or tasks do not cite it, the applicable Visual contract is missing, or the tasks have no visual verification task
- **THEN** the check refuses and names the missing artifact and the remedy

#### Scenario: Intake definition evidence

- **WHEN** the change-intake definition is read
- **THEN** its spec step carries the `pnpm design:mockups:check {name}` check prompt and evidence, and its seven steps and owned spec-review step are unchanged
