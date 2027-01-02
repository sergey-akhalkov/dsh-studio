# Spec Delta

## MODIFIED Requirements

### Requirement: The change names the issues it fixes

A change that fixes ordinary GitHub issues SHALL list each one in `proposal.md` on its own line as `Fixes #<n>`. A change that only informs an issue SHALL use `Refs #<n>`; `Refs` never closes an issue. A retro hypothesis Change SHALL use `Refs #<n>` or a plain link for its entire lifetime and MUST NOT use `Fixes`, `Closes` or `Resolves` for its retro issue; only the retro writer or owner closes that issue after the final recorded decision.

#### Scenario: A fixing change names its issues

- **WHEN** an ordinary fixing change's `proposal.md` carries `Fixes #9`
- **THEN** the release closeout treats issue 9 as fixed by that change

#### Scenario: A reference never closes

- **WHEN** a change's `proposal.md` carries only `Refs #11`
- **THEN** the release closeout leaves issue 11 open

#### Scenario: A retro hypothesis is not a release-fixed issue

- **WHEN** a retro hypothesis Change names its issue
- **THEN** it uses `Refs #N` or a plain link, never a closing directive, and release closeout treats it as reference-only even if an archived copy contains a stray `Fixes`

### Requirement: A release closes the issues it fixed
A published release SHALL close every still-open issue named by `Fixes` in an archived change in its release window, with one comment naming the tag, Release URL and archived path. Issues carrying `retro` MUST be skipped without comment and reported protected. Closeout runs only after market publication and a confirmed GitHub Release.

#### Scenario: A shipped fix closes its issue

- **WHEN** a tag is published, its GitHub Release exists, and an archived change in that release names `Fixes #9` while issue 9 is open
- **THEN** issue 9 receives one comment with the tag, the Release URL, and the archived change path, and is closed with reason `completed`

#### Scenario: A publication failure closes nothing

- **WHEN** the validation or the Pages deployment fails
- **THEN** no GitHub Release is created and no issue is commented on or closed

#### Scenario: A failed Release closes nothing

- **WHEN** the market published but the `release` job failed to create the GitHub Release
- **THEN** no issue is commented on or closed

#### Scenario: A change that names no issue closes nothing

- **WHEN** every archived change in the window names no `Fixes` issue
- **THEN** the closeout posts nothing and exits successfully

#### Scenario: A release tag selects its own window

- **WHEN** the closeout runs for tag `v1.0.0` from a checkout that also contains archives and edited proposals from later releases
- **THEN** the plan names only the issues fixed by the changes archived between `v0.9.0` and `v1.0.0`, read at that tag

#### Scenario: A retro hypothesis is protected

- **WHEN** a stable release closeout finds an open issue carrying `retro` even with a stray `Fixes #N` in an archived proposal
- **THEN** it leaves the issue open, posts no closeout comment, reports the protected skip and does not treat the skip as a failed closeout

### Requirement: The closeout is idempotent and respects a decision

Running the closeout twice for one release MUST NOT post a second comment and MUST NOT attempt to close an already closed issue. An issue labelled `wontfix`, `invalid` or `retro` MUST be skipped.

#### Scenario: A rerun is a no-op

- **WHEN** the closeout runs again for the same tag
- **THEN** every already closed issue is skipped and no comment is posted twice

#### Scenario: An owner decision stands

- **WHEN** a planned issue carries the `wontfix` or `invalid` label
- **THEN** it is skipped with that reason and stays open

#### Scenario: A protected retro issue stays open

- **WHEN** a rerun finds a planned issue carrying `retro`
- **THEN** it is skipped as protected, stays open and receives no closeout comment
