# Spec Delta

## ADDED Requirements

### Requirement: Inbound Telegram media

The bridge SHALL accept owner media in a bound session topic: a voice note, animation/GIF, audio
file, document, or photo. A voice note SHALL be decoded from OGG/Opus to canonical 16 kHz mono
PCM16 WAV and transcribed through the installed DSH `speechToText` service; the transcript SHALL be
admitted as the prompt text. Images SHALL be admitted as inline image parts, other files SHALL be
stored through DSH file uploads and cited by receipt, and a caption SHALL be included as prompt
text. Media outside a session topic MUST be refused, non-owner or foreign-chat media MUST be
ignored, and failed or unavailable processing SHALL return a Telegram notice without queueing a
partial prompt. Downloads SHALL be bounded at 20 MiB, voice input at 120 seconds, and retries of the
same update SHALL keep one admission.

#### Scenario: Voice note becomes a prompt

- **WHEN** the owner sends a voice note in a session topic and speech recognition succeeds
- **THEN** its transcript is queued in that session as a normal user prompt and the update is
  consumed once

#### Scenario: Captioned file becomes an attachment prompt

- **WHEN** the owner sends a captioned image or document in a session topic
- **THEN** the session receives the caption plus the image or file receipt in one user message

#### Scenario: Media outside a topic is refused

- **WHEN** the owner sends a voice note or document in the General topic
- **THEN** no connector is called, no prompt is queued, and a notice explains that media belongs
  in a session topic

#### Scenario: Speech service unavailable

- **WHEN** a voice note arrives on a machine without the speech service or a usable recognizer
- **THEN** the bridge returns a notice, queues nothing, and leaves the session unchanged

### Requirement: Agent artifact sharing to Telegram

The bridge SHALL register a `telegram_send_file` tool for live root sessions. The tool SHALL accept
a local `file_path` (resolved against the session working directory) and an optional plain-text
caption, refuse source-code and obvious credential files by extension, refuse files over 50 MiB,
and refuse subagent sessions or a bridge without an active runtime. It SHALL send GIF files as
animations and other files as documents to the session's Telegram topic, creating that topic when
missing. File bytes SHALL travel in bounded chunks to the active Hub and SHALL be sent only while
the Hub holds an active leader lease; they MUST NOT be written into Raft state or the text outbox.
The tool SHALL return the Telegram message id on success and a clear error when delivery is not
confirmed, without automatic retry.

#### Scenario: Agent shares a GIF

- **WHEN** a root session calls `telegram_send_file` with a local GIF path
- **THEN** the active Hub receives the chunks, sends one `sendAnimation` message in the session's
  topic, and the tool returns its message id

#### Scenario: HTML artifact is shared

- **WHEN** a root session calls `telegram_send_file` with an HTML file
- **THEN** the file is uploaded as a document and the source-code filter does not block it

#### Scenario: Source code is refused

- **WHEN** the tool is called with a `.ts`, `.js`, `.py`, or similar source-code path
- **THEN** the tool rejects it before any upload RPC and no Telegram message is sent

#### Scenario: Leader changes during a transfer

- **WHEN** the Hub loses its lease after receiving only part of the chunks
- **THEN** the transfer does not complete, no partial file is sent, and the tool reports failure

### Requirement: Voice Input available in the shipped setup

The setup SHALL select `@deepseek-ai/dsh-experimental-voice-input-bundle` among its shipped
optional bundles so the built-in speech service and DeepSeek cloud provider are installed for
Telegram voice notes. A profile without the speech service MUST keep the bridge operational for
text and file prompts.

#### Scenario: Fresh setup installs voice support

- **WHEN** a profile is installed from the setup
- **THEN** the Voice Input bundle is selected and Telegram voice notes can use the built-in speech
  service when a DeepSeek credential exists
