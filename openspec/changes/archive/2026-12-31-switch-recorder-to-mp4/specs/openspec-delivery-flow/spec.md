# Spec Delta

## REMOVED Requirements

### Requirement: Final GIF evidence

**Reason**: The recorder now produces H.264 MP4, and Git/GitHub and the owner's delivery path accept single-play MP4 video. Requiring a GIF would force a conversion back to the format this change removes.

**Migration**: Use the new `Final motion evidence` requirement: record and attach a sanitized single-play H.264 MP4 on the final tree, and keep GIF only for a destination that explicitly requires GIF. Replace GIF wording in the delivery guidance, rulebook and task templates with motion-evidence wording.

## ADDED Requirements

### Requirement: Final motion evidence

For visible behavior, the final serial group SHALL record a sanitized single-play H.264 MP4 motion demonstration of the approved scenario on the final tree, inspect it, and attach it to the PR. A GIF MAY be used only when the destination explicitly requires GIF. For no visible behavior it SHALL state why motion evidence is not applicable. A local path MUST NOT be reported as a PR attachment. If the demo exposes a defect, code changes SHALL invalidate the gate.

#### Scenario: Visible behavior

- **WHEN** a change affects visible behavior and integration review has PASSed
- **THEN** the motion-evidence task records and inspects the approved scenario in an H.264 MP4, and the PR task attaches it

#### Scenario: Destination requires GIF

- **WHEN** the authorized destination explicitly requires GIF
- **THEN** a sanitized GIF of the approved scenario on the final tree MAY be recorded, inspected and attached instead

#### Scenario: No visible behavior

- **WHEN** a change has no visible behavior
- **THEN** the delivery record states why motion evidence is not applicable without inventing a demo

#### Scenario: Local path is not an attachment

- **WHEN** no authorized upload mechanism can attach the motion evidence to the PR
- **THEN** the PR task remains open and records that the attachment is pending

## MODIFIED Requirements

### Requirement: Final serial task group and conformance

The final serial task group SHALL end with conformance, full-gate, integration-review, conditional motion-evidence and PR tasks. The conformance task SHALL map every delta requirement and scenario, proposal goal and design decision to concrete code and test/check evidence. It MUST be complete before integration review.

#### Scenario: All lanes ready

- **WHEN** all implementation tasks and lane reviews are complete on the merged tree
- **THEN** conformance, full gate, integration review, motion-evidence and PR tasks run in the final serial group

#### Scenario: Conformance coverage

- **WHEN** the conformance task is checked
- **THEN** every requirement, scenario, proposal goal and design decision has code and test/check evidence

### Requirement: Integration review before PR

Integration review SHALL run on the combined tree after all lane reviews pass, lanes merge and the full gate passes. It SHALL return `met` or `gap` evidence for every requirement and scenario; any gap, missing row or proposal/design contradiction blocks PASS. The first round SHALL be full; later rounds SHALL focus on changed inputs and prior findings. New code, merges or base updates invalidate PASS; checkbox state, review records and motion-evidence bookkeeping do not. No code changes follow a PASS before PR.

#### Scenario: Integration gate

- **WHEN** all tasks, lane reviews and the full integrated gate are green
- **THEN** an independent reviewer checks the combined tree and returns the complete conformance verdict

#### Scenario: Conformance gap

- **WHEN** any requirement or scenario lacks `met` evidence
- **THEN** integration review returns FINDINGS and the PR task cannot close

#### Scenario: Code changes after PASS

- **WHEN** code changes after a recorded integration PASS
- **THEN** the PASS is stale and must be re-obtained before the PR is opened

### Requirement: Final PR task

The PR task SHALL open the PR after integration PASS and motion-evidence preparation, include the change link, review records, checks, motion evidence and deferred findings, and keep the worktree. Before opening or updating it, the task SHALL refresh the branch from the current target branch, resolve conflicts, rerun required checks when code or base changed, and verify no merge conflicts. Every change's final `tasks.md` group SHALL include that refresh and check. Merge, spec sync and archive stay separate.

#### Scenario: PR review

- **WHEN** the PR is opened
- **THEN** the human reviewer can see the change link, review records, checks, motion evidence and deferred non-blocking findings, and the worktree remains available

#### Scenario: Merge is separate

- **WHEN** the PR is open and reviewed
- **THEN** no merge, spec sync or archive has been performed by the PR task

#### Scenario: Branch refreshed before PR

- **WHEN** the PR is opened or updated after the target branch advanced
- **THEN** the working branch contains the current target branch, conflicts are resolved, required checks are rerun when code or the base changed, and the PR is mergeable with no merge conflicts
