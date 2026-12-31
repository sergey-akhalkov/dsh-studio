# hindsight-memory Delta Spec

## MODIFIED Requirements

### Requirement: Live verification before release

Before RC or stable publication, acceptance SHALL pass against the candidate in an isolated profile: health check, fact retain/recall in a fresh session, local-endpoint diagnostics, and row-disable for tools and injection. Alpha and owner-requested interim RCs carrying `Hindsight-Interim-Release: owner-requested` (while Hindsight uses old flow) MAY publish with a blocked report and are not acceptance passes; stable requires pass. Automated checks MUST NOT require a Hindsight server or LLM key.

#### Scenario: Owner acceptance

- **WHEN** the owner runs the documented acceptance against the release candidate on a machine with the local Hindsight server and DeepSeek API key
- **THEN** the first session retains a fact, a fresh session recalls it or reads the corresponding knowledge page, diagnosis reports the loopback endpoint, and disabling the row stops the tools and injection

#### Scenario: Failed candidate blocks publication

- **WHEN** the release-candidate acceptance returns a failed or malformed report
- **THEN** no RC or stable tag is pushed and no new RC or stable market version is published, while an alpha test release MAY publish with the blocked report

#### Scenario: Owner-requested interim RC with blocked acceptance

- **WHEN** an owner-requested interim RC carries `Hindsight-Interim-Release: owner-requested` and the report result is blocked without failed checks
- **THEN** the interim RC MAY publish as a prerelease, is not treated as accepted, and stable still requires passing live acceptance

#### Scenario: Alpha test release with blocked acceptance

- **WHEN** an alpha release is published while the acceptance report is blocked
- **THEN** the alpha release is a prerelease and is not treated as accepted or as an RC candidate

#### Scenario: Checks without a server

- **WHEN** the repository checks run on a machine with no Hindsight server
- **THEN** they pass without attempting a live memory call

### Requirement: Exact upstream pin and update path

The setup SHALL depend on one exact Hindsight package version. Updating that version MUST be a set release that bumps the pin, regenerates and rebuilds the setup, passes the repository checks, and repeats the live acceptance before an RC or stable release. The setup MUST NOT accept an unbounded version range or rely on the plugin's in-profile self-update for upgrades.

#### Scenario: Pinned installation

- **WHEN** the released setup is installed
- **THEN** the profile fetches the exact pinned Hindsight version and no other version

#### Scenario: Update release

- **WHEN** the owner updates Hindsight
- **THEN** the new version ships in a new set release, the previous release remains installable, and the live acceptance passes before an RC or stable release

#### Scenario: Alpha test update

- **WHEN** a Hindsight update is published first as an alpha test release while acceptance is blocked
- **THEN** the alpha release is allowed as a prerelease and a later RC or stable release still requires passing live acceptance

#### Scenario: No version drift

- **WHEN** repository validation inspects the Hindsight dependency
- **THEN** it reports an error for a range, a latest tag, or a version other than the recorded exact pin
