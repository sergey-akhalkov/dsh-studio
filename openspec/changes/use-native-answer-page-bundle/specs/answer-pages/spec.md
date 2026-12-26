# Spec Delta

## ADDED Requirements

### Requirement: Adapter over the separately installed native skill

The repository MUST NOT redistribute the answer-me-with-html skill, renderer, references, or
licenses inside `@dsh-studio/plugin-answer-page`. A separate native `answer-me-with-html` bundle,
committed to `dsh.json` and mirrored by the installer as a commit-pinned git spec, SHALL own those
files. The plugin SHALL provide an adapter with the `answer-me-with-html` skill name that supplies
the DSH catalog description, reads the installed upstream `SKILL.md` when loaded, appends a clearly
separated deployment-policy note, sets the resource base to the installed upstream skill directory,
and lists no candidate while the native bundle is absent. Its rank MUST be lower than the bundled
upstream root and higher than a project or user skill, so the adapter shadows the upstream catalog
entry while a local override still wins.

#### Scenario: Native bundle installed

- **WHEN** the profile has both the native `answer-me-with-html` bundle and this adapter
- **THEN** the skills catalog lists one `answer-me-with-html` entry with the adapter description and rank

#### Scenario: Loaded body and resource base

- **WHEN** the adapter entry is loaded
- **THEN** its content is the installed upstream `SKILL.md` followed by the separated DSH policy note, and its resource base is the installed upstream skill directory

#### Scenario: Local override still wins

- **WHEN** a project or user skill named `answer-me-with-html` exists
- **THEN** the catalog resolves that local definition instead of the adapter entry

#### Scenario: Native bundle absent

- **WHEN** the native `answer-me-with-html` package is not installed in the profile
- **THEN** the adapter lists no candidate, loads nothing, and reports no error

## MODIFIED Requirements

### Requirement: Offline render

Every render SHALL run with the installed native CLI's update check disabled, so the CLI starts no
background update process and makes no request to the upstream repository. Rendering MUST succeed
without network access.

#### Scenario: No update check

- **WHEN** the installed native CLI renders a page in a session
- **THEN** it performs no upstream request and starts no detached update process

#### Scenario: Offline rendering

- **WHEN** the machine has no network access
- **THEN** the page renders normally

### Requirement: Deployment flow owns the loaded policy

The loaded skill text SHALL make this deployment's render flow authoritative over the installed
upstream body where the two disagree: a workspace draft file rendered by path with `-o`, `AM_HOME`,
`AM_NO_UPDATE_CHECK=1`, and `--no-open`, never stdin and never the default
`~/.answer-me-with-html` directory. The text MUST state that the upstream always-on mode is not
enabled here.

#### Scenario: Conflicting body instructions

- **WHEN** the installed upstream body describes stdin rendering or the default home output
- **THEN** the adapter text names the deployment flow as the one to follow

#### Scenario: Always-on stays off

- **WHEN** the skill text is presented
- **THEN** it does not enable the upstream `[answer-me-with-html always-on]` reminder

### Requirement: Always-on trigger section

The plugin SHALL register one always-on system-prompt section named `dsh-studio:answer-page` at
order 140 that, before the reply is composed, tells the agent to load the `answer-me-with-html`
skill and render one page for a flow, architecture, request path, comparison of three or more
options, hierarchy, ranked findings, or state machine, even when the user did not ask. A row
configured `alwaysOn: false` SHALL keep the adapter over the installed skill and register no
section.

#### Scenario: Default prompt

- **WHEN** the answer-page row is active with default configuration and the native bundle is installed
- **THEN** the assembled system prompt contains the section and the skill catalog lists `answer-me-with-html`

#### Scenario: Proactive page

- **WHEN** the user asks a complex explanation without asking for a page
- **THEN** the agent renders one page and returns a short reply that links it

#### Scenario: Configuration opt-out

- **WHEN** the row is configured with `alwaysOn: false`
- **THEN** the prompt contains no section and the installed skill remains cataloged and loadable through the adapter
