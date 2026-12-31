# Recorder runtimes

The Windows x64 FFmpeg distribution is stored as a deterministic gzip asset so the repository and
installed bundle stay below individual file-size limits. The Host extracts it once into the
per-user cache (`%LOCALAPPDATA%/dsh-studio/computer-use-recorder/<sha256>/win32-x64`), verifies
the executable SHA-256 from `runtime.provenance.json`, and reuses the extracted file. It never
downloads or executes package-manager/install scripts during recording.

- FFmpeg `2026-12-24-git-2e805fa820-essentials_build-www.gyan.dev` provides `gfxcapture`
  with `dup_frames`, D3D11 download, FFV1, Matroska, scaling, `libx264`, the MP4 muxer and
  `null` output. The build is GPL-3.0-or-later; its license is in `win32-x64/FFMPEG-LICENSE.txt`.
  The exact configuration reported by the packaged binary is in `win32-x64/FFMPEG-BUILD-CONFIG.txt`
  (including `--enable-gpl --enable-version3` and `--enable-libx264`).
  Corresponding source: the FFmpeg revision `2e805fa820` and its bundled libraries from
  <https://ffmpeg.org/download.html> and the build recipe/source links at
  <https://www.gyan.dev/ffmpeg/builds/>.

The plugin's own MIT license does not replace the FFmpeg license. Redistributing a built package
must retain the FFmpeg license text, `runtime.provenance.json`, and this file, and must make the
corresponding source available under GPLv3. The bundled executable is an unmodified upstream build
with pinned digests in `runtime.provenance.json`; signing and release publication remain separate
release steps recorded in the OpenSpec change `add-computer-use-recorder`.
