# Tasks

## 1. Telegram client media support

- [x] Add bounded file lookup/download and multipart document/animation uploads to the Telegram client

## 2. Inbound media

- [x] Classify topic media at the Hub and pass a descriptor to the owning Connector
- [x] Decode Telegram voice notes and transcribe them through the built-in speech service
- [x] Admit images inline and generic files through DSH file uploads with captions

## 3. Outbound artifacts

- [x] Register `telegram_send_file` and validate paths, limits, and the source-code/credential filter
- [x] Stream file chunks through the active Hub and send under the leader-lease gate

## 4. Setup and documentation

- [x] Select the Voice Input bundle in `dsh.json` and `install.ps1`
- [x] Update the Telegram guide, plugin README, and plugin locale description

## 5. Verification

- [x] Add unit tests for media helpers, client, Connector, Hub, and the agent tool
- [x] Run the Telegram test suite and static checks, and sync the delta spec
