# Spec Delta

## MODIFIED Requirements

### Requirement: Agent artifact sharing to Telegram

The bridge SHALL register a `telegram_send_file` tool for live root sessions. The tool SHALL accept a local `file_path` (resolved against the session working directory) and an optional plain-text caption, refuse source-code and obvious credential files by extension, refuse files over 50 MiB, and refuse subagent sessions or a bridge without an active runtime. It SHALL send GIF files and silent H.264 MP4 files as animations and all other files, including MP4 files with audio or another video codec, as documents to the session's Telegram topic, creating that topic when missing. File bytes SHALL travel in bounded chunks to the active Hub and SHALL be sent only while the Hub holds an active leader lease; they MUST NOT be written into Raft state or the text outbox. The tool SHALL return the Telegram message id on success and a clear error when delivery is not confirmed, without automatic retry.

#### Scenario: Agent shares a GIF

- **WHEN** a root session calls `telegram_send_file` with a local GIF path
- **THEN** the active Hub receives the chunks, sends one `sendAnimation` message in the session's topic, and the tool returns its message id

#### Scenario: Agent shares a silent H.264 MP4

- **WHEN** a root session calls `telegram_send_file` with a local MP4 path whose video is H.264 and which has no audio stream
- **THEN** the active Hub receives the chunks, sends one `sendAnimation` message in the session's topic, and the tool returns its message id

#### Scenario: Agent shares an MP4 that is not a silent H.264 animation

- **WHEN** a root session calls `telegram_send_file` with an MP4 path that has an audio stream or a non-H.264 video codec
- **THEN** the Hub sends it as a `sendDocument` message and the tool returns its message id

#### Scenario: HTML artifact is shared

- **WHEN** a root session calls `telegram_send_file` with an HTML file
- **THEN** the file is uploaded as a document and the source-code filter does not block it

#### Scenario: Source code is refused

- **WHEN** the tool is called with a `.ts`, `.js`, `.py`, or similar source-code path
- **THEN** the tool rejects it before any upload RPC and no Telegram message is sent

#### Scenario: Leader changes during a transfer

- **WHEN** the Hub loses its lease after receiving only part of the chunks
- **THEN** the transfer does not complete, no partial file is sent, and the tool reports failure

### Requirement: Agent artifact prompt guidance

While its runtime is active, the bridge SHALL register an always-on prompt section of at most 600 UTF-8 bytes telling agents that root-session replies mirror to Telegram and that finished HTML reports or pages, GIFs, videos, screenshots, images, and PDFs SHALL be sent with `telegram_send_file` before ending the turn because `present` alone does not send them. The tool description SHALL name those artifacts and the same caveat.

#### Scenario: Agent is told to share finished artifacts

- **WHEN** the bridge runtime is active
- **THEN** the assembled system prompt tells the agent that replies mirror to Telegram and to send finished HTML reports or pages, GIFs, videos, screenshots, images, and PDFs with `telegram_send_file` before ending the turn, and the tool description carries the same artifact list and the `present` caveat

#### Scenario: No bridge runtime adds no prompt section

- **WHEN** the plugin is enabled only as a joinable LAN node and no bridge runtime is wired
- **THEN** the plugin registers no Telegram prompt section; only that section is runtime-gated

#### Scenario: Prompt section stays within its budget

- **WHEN** the Telegram prompt section is assembled for an active bridge runtime
- **THEN** its text is at most 600 UTF-8 bytes

### Requirement: Fallback contract artifact rule

The always-on working-principles fallback contract SHALL include one rule telling agents to send finished HTML reports, GIFs, videos, screenshots, and other user files to Telegram before ending the turn when `telegram_send_file` is available.

#### Scenario: Fallback contract carries the artifact rule

- **WHEN** the working-principles fallback contract is assembled
- **THEN** it tells the agent to send finished HTML reports, GIFs, videos, screenshots, and other user files to Telegram before ending the turn when `telegram_send_file` is available
