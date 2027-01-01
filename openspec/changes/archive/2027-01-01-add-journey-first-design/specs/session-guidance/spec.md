# Spec Delta

## MODIFIED Requirements

### Requirement: Bounded prompt cost

Each always-on contribution SHALL stay within its documented budget: fallback contract with footer
1,600 UTF-8 bytes and 400 estimated tokens; RTK 300; change-delegation 800 bytes and 200 tokens;
answer-page 150; huashu-design interface rule 800 bytes and 200 tokens. One estimated token is one
quarter of the rendered UTF-8 byte count. Validation or the owning plugin's test MUST fail over budget
and report the owner and size.

#### Scenario: Within budget

- **WHEN** validation measures each packaged always-on contribution after rendering
- **THEN** it passes and reports each measured size

#### Scenario: Over budget

- **WHEN** an edit grows an always-on contribution past its documented budget
- **THEN** validation fails and reports the owning plugin and the measured size
