# hindsight-memory Delta Spec

## MODIFIED Requirements

### Requirement: Live verification before release

Before an RC or stable publication, the owner acceptance SHALL pass against the release candidate in an isolated profile: a health check, a first session that stores a fact, a fresh session that recalls it, diagnostics naming the local endpoint, and a row-disable check for tools and injection. Alpha test releases MAY publish with a blocked acceptance report. Automated repository checks MUST NOT require a running Hindsight server or an LLM key.

#### Scenario: Owner acceptance

- **WHEN** the owner runs the documented acceptance against the release candidate on a machine with the local Hindsight server and DeepSeek API key
- **THEN** the first session retains a fact, a fresh session recalls it or reads the corresponding knowledge page, diagnosis reports the loopback endpoint, and disabling the row stops the tools and injection

#### Scenario: Failed candidate blocks publication

- **WHEN** the release-candidate acceptance fails
- **THEN** no RC or stable tag is pushed and no new RC or stable market version is published, while an alpha test release MAY publish with the blocked report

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
