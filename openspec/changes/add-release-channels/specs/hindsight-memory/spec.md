# hindsight-memory Delta Spec

## MODIFIED Requirements

### Requirement: Live verification before release

Before ordinary RC or stable publication, acceptance SHALL pass in an isolated profile: health check, fresh-session fact recall, local-endpoint diagnostics, and row-disable for tools and injection. Alpha and owner-requested interim RCs (`Hindsight-Interim-Release: owner-requested`, old Hindsight flow) MAY publish with a valid blocked report; interim RC is not an acceptance pass or verified delivery RC; stable requires pass. Automated checks MUST NOT require a Hindsight server or LLM key.

#### Scenario: Owner acceptance

- **WHEN** the owner runs the documented acceptance against the release candidate on a machine with the local Hindsight server and DeepSeek API key
- **THEN** the first session retains a fact, a fresh session recalls it or reads the corresponding knowledge page, diagnosis reports the loopback endpoint, and disabling the row stops the tools and injection

#### Scenario: Failed candidate blocks publication

- **WHEN** the release-candidate acceptance returns a failed or malformed report
- **THEN** no RC or stable tag is pushed and no new RC or stable market version is published, while an alpha test release MAY publish with the blocked report

#### Scenario: Owner-requested interim RC with blocked acceptance

- **WHEN** an owner-requested interim RC carries `Hindsight-Interim-Release: owner-requested` and the report result is blocked without failed checks
- **THEN** the interim RC MAY publish only when every active and archived report is checked and each is either a passing report or a structurally valid blocked report without failed checks; it is a prerelease, is not treated as accepted or as a verified delivery RC, does not complete delivery, and stable still requires passing live acceptance

#### Scenario: Alpha test release with blocked acceptance

- **WHEN** an alpha release is published while the acceptance report is blocked
- **THEN** the alpha release is a prerelease and is not treated as accepted or as an RC candidate

#### Scenario: Checks without a server

- **WHEN** the repository checks run on a machine with no Hindsight server
- **THEN** they pass without attempting a live memory call

### Requirement: Exact upstream pin and update path

The setup SHALL depend on one exact Hindsight package version. Updating that version MUST be a set release that bumps the pin, regenerates and rebuilds the setup, passes the repository checks, and repeats live acceptance before an ordinary RC or stable release; an owner-requested interim RC follows the blocked-report exception above and does not complete verified delivery. The setup MUST NOT accept an unbounded version range or rely on the plugin's in-profile self-update for upgrades.

#### Scenario: Pinned installation

- **WHEN** the released setup is installed
- **THEN** the profile fetches the exact pinned Hindsight version and no other version

#### Scenario: Update release

- **WHEN** the owner updates Hindsight
- **THEN** the new version ships in a new set release, the previous release remains installable, and live acceptance passes before an ordinary RC or stable release (the interim RC exception above does not complete verified delivery)

#### Scenario: Alpha test update

- **WHEN** a Hindsight update is published first as an alpha test release while acceptance is blocked
- **THEN** the alpha release is allowed as a prerelease and a later ordinary RC or stable release still requires passing live acceptance; an owner-requested interim RC follows the blocked-report exception above and does not complete verified delivery

#### Scenario: No version drift

- **WHEN** repository validation inspects the Hindsight dependency
- **THEN** it reports an error for a range, a latest tag, or a version other than the recorded exact pin
