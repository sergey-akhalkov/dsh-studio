# Recorder runtimes

The Windows x64 distributions are stored as deterministic gzip assets so the repository and
installed bundle stay below individual file-size limits. The Host extracts them once into the
per-user cache (`%LOCALAPPDATA%/dsh-studio/computer-use-recorder/<sha256>/win32-x64`), verifies
the executable SHA-256 from `runtime.provenance.json`, and reuses the extracted files. It never
downloads or executes package-manager/install scripts during recording.

- FFmpeg `2026-12-24-git-2e805fa820-essentials_build-www.gyan.dev` provides `gfxcapture`
  with `dup_frames`, D3D11 download, FFV1,
  Matroska, scaling and YUV4MPEG output. The build is GPL-3.0-or-later; its license is in
  `win32-x64/FFMPEG-LICENSE.txt`. Corresponding source: <https://www.gyan.dev/ffmpeg/builds/> and
  <https://ffmpeg.org/download.html>.
- gifski `1.34.0` is AGPL-3.0-or-later; its license is in `win32-x64/GIFSKI-LICENSE.txt`.
  Corresponding source: <https://github.com/ImageOptim/gifski/releases/tag/1.34.0>.

Runtime redistribution and signing are release gates recorded in the OpenSpec change
`add-computer-use-recorder`.
