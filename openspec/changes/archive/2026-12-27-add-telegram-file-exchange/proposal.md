# Proposal

## Why

The Telegram bridge currently exchanges only text with DSH sessions. The owner wants to send a
voice note or attach a file in a Telegram session topic and have it treated like a normal prompt,
and wants the agent to be able to share finished artifacts (GIFs, HTML pages, images, documents)
back to Telegram without sending source code.

## What Changes

- Download owner media in a session topic and admit it as a normal DSH prompt. Voice notes are
  decoded from OGG/Opus to canonical 16 kHz WAV and transcribed through the installed DSH
  `speechToText` service; images become inline image parts and other files become DSH file-upload
  receipts. Captions become prompt text and failures produce a Telegram notice.
- Add the `telegram_send_file` agent tool. It accepts a local path and optional caption, refuses
  source-code and credential files by extension, sends GIFs as animations and other files as
  documents, and transfers bytes in bounded chunks through the active Hub's leader-lease gate.
- Select `@deepseek-ai/dsh-experimental-voice-input-bundle` in the shipped setup so Telegram voice
  transcription has the built-in DeepSeek cloud recognizer available.
- Document the new behavior, limits, and error handling in the plugin README and Telegram guide.

## Capabilities

### Modified Capabilities

- `telegram-bridge`: adds inbound voice/file prompts and outbound artifact sharing to the existing
  private forum mesh.

## Impact

- `packages/plugin-telegram`: Telegram client, mesh Hub/Connector, media helpers, agent tool, tests.
- `dsh.json` and `install.ps1`: select the optional Voice Input bundle.
- New runtime dependency `ogg-opus-decoder@1.6.0` (WebAssembly, no native build).
