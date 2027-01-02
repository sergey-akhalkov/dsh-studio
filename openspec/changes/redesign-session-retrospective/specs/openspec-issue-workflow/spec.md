# Spec Delta

## MODIFIED Requirements

### Requirement: Release closeout and issue state stay independent

Archive completion, merge and phase done labels SHALL NOT close any issue or declare a release. Ordinary issues keep the existing release closeout from archived `Fixes`; phase completion MUST NOT invoke it. A `retro` issue is excluded from release-driven closure and is closed only by its designated retro writer or owner after the final recorded decision and required verified dispositions.

#### Scenario: Archive completes before a release

- **WHEN** an archive PR merges while its delivery release is not yet verified as released
- **THEN** the issue remains open and the archive state does not claim release completion

#### Scenario: Release closes a fixed issue

- **WHEN** the existing release closeout later finds an archived change naming an ordinary issue with `Fixes` and the release succeeds
- **THEN** the existing closeout closes the issue once and the orchestration plugin does not add a duplicate completion comment

#### Scenario: Phase completion does not close a retro issue

- **WHEN** an OpenSpec phase completes or its archive PR merges on a retro-labelled issue
- **THEN** no plugin closure occurs; the retro label and state control closure

#### Scenario: Release closeout leaves a retro issue open

- **WHEN** release closeout finds an archived change naming a retro-labelled issue with `Fixes`
- **THEN** the issue remains open with no release-closeout comment, and only its designated retro writer or owner closes it after the final retro outcome
