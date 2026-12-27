# Design

## Context

Only the elected Hub polls Telegram updates and sends messages. Each session lives on one machine's
Connector, which already has the shared bot token and owns the DSH services (`speechToText`,
`fileUploads`, `sessionController`). Mesh RPC frames are capped at 1 MiB, and Raft state holds no
binary payloads.

## Decisions

- **Inbound media is classified at the Hub, processed at the session's Connector.** The Hub turns a
  `voice`, `animation`, `document`, `audio`, or largest `photo` into a small descriptor and invokes
  `connector.prompt` with that descriptor. The Connector downloads the file from Telegram's file
  endpoint using the shared token, so no bytes cross mesh RPC and the Hub stays the only update
  poller. The existing request id keeps admission idempotent.
- **Voice decoding is local.** Telegram voice notes are OGG/Opus while DSH speech providers require
  canonical 16 kHz mono PCM16 WAV. `ogg-opus-decoder` (WASM) decodes directly to 16 kHz in memory.
  The Connector then calls `ctx.speechToText.resolve()` and `transcribe()`, which uses DSH's
  configured language and provider selection; the automatic preference is DeepSeek cloud ASR.
  Audio is never persisted and raw audio is never sent to the model as a fallback.
- **Inbound files use the same admission path as the Web composer.** Images become inline image
  parts and other files are staged with `ctx.fileUploads.uploadStream(sessionId, ...)`, then cited in
  the prompt by receipt. `sessionController.prompt` consumes the receipt and writes the ordinary
  user message to the session. Captions are added as a text part before the attachment.
- **Outbound files use a model tool and transient chunked RPC.** `telegram_send_file` validates the
  path, size, and extension on the Connector, splits bytes into 384 KiB chunks, and sends them to
  the active Hub over `hub.fileShare`. The Hub accumulates chunks in memory (bounded count, bytes,
  and TTL), ensures the session topic, and sends only through its existing lease-gated Telegram
  call. File bytes are intentionally not placed in Raft or the text outbox; an unknown outcome is
  reported to the agent and not retried automatically.
- **Outbound method and filter.** GIFs use `sendAnimation`; all other files use `sendDocument`.
  Source-code extensions and obvious credential files are refused at the Connector and re-checked
  by name at the Hub. HTML and other finished artifacts are allowed. This is an extension-based
  policy, documented as such.
- **Setup enables voice input.** `install.ps1` and `dsh.json` select the existing optional Voice
  Input bundle so fresh setups include the speech service and DeepSeek cloud provider. A profile
  without the service still installs cleanly and returns a clear Telegram notice for voice notes.

## Risks

- Telegram Bot API limits downloads to 20 MiB and uploads to 50 MiB; voice recognition is capped at
  120 seconds. Albums arrive as separate messages and become separate prompts.
- Source-code detection cannot see renamed files or archives; the filter is deliberately minimal.
- A leader change mid-transfer loses the in-memory chunks; the agent can retry as a new tool call.
