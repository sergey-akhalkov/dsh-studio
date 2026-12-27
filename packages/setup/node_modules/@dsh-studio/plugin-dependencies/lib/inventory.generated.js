export const INVENTORY = {
    "version": 1,
    "prerequisiteCoverage": [
        {
            "id": "uv",
            "document": "docs/install.md",
            "command": "`uv` on `PATH`"
        },
        {
            "id": "rtk",
            "document": "docs/rtk.md",
            "command": "rtk --version"
        },
        {
            "id": "python",
            "document": "docs/install.md",
            "command": "python -m playwright install chromium"
        },
        {
            "id": "playwright",
            "document": "docs/install.md",
            "command": "pip install playwright"
        },
        {
            "id": "ffmpeg",
            "document": "docs/install.md",
            "command": "ffmpeg"
        }
    ],
    "exclusions": {
        "build": [
            {
                "package": "@biomejs/biome",
                "reason": "Lint and format tooling; it never ships in a bundle."
            },
            {
                "package": "@deepseek-ai/cordis",
                "reason": "Type-checking peer only; the installed Harness provides Cordis."
            },
            {
                "package": "@deepseek-ai/dsh-error",
                "reason": "Build-time type source for a vendored copy; no shipped package imports it."
            },
            {
                "package": "@deepseek-ai/dsh-plugin-market-index",
                "reason": "Build-time validation of the release market artifact."
            },
            {
                "package": "@types/node",
                "reason": "Type declarations only."
            },
            {
                "package": "@types/react",
                "reason": "Type declarations only."
            },
            {
                "package": "@types/semver",
                "reason": "Type declarations only."
            },
            {
                "package": "esbuild",
                "reason": "Client-bundle build tool; the emitted bundle ships without it."
            },
            {
                "package": "semver",
                "reason": "Test oracle for the local range evaluator; no runtime import."
            },
            {
                "package": "tinyglobby",
                "reason": "Build-time glob helper for the scripts; no shipped package imports it."
            },
            {
                "package": "typescript",
                "reason": "Compiler only."
            },
            {
                "package": "vite",
                "reason": "Development host and client build tooling only."
            },
            {
                "package": "vitest",
                "reason": "Test runner only."
            }
        ],
        "host": [
            {
                "name": "Windows PowerShell 5.1+",
                "reason": "Shell requirement with neither a version the setup reads nor a command it runs; the installer checks it before changing anything."
            }
        ]
    },
    "rows": [
        {
            "id": "openspec-runtime",
            "name": "OpenSpec runtime",
            "usedBy": "OpenSpec",
            "group": "runtime",
            "shape": "presence",
            "pinned": null,
            "source": {
                "kind": "github",
                "repository": "Fission-AI/OpenSpec"
            },
            "owner": {
                "document": "docs/openspec.md",
                "field": "Runtime configuration"
            },
            "update": {
                "class": "machine",
                "command": "Change the OpenSpec plugin runtime configuration or retry its readiness",
                "followUp": [
                    "Use the OpenSpec plugin's runtime settings, override, or opt-out; the dashboard only observes the selected runtime.",
                    "Runtime updates activate without editing this inventory or releasing the setup."
                ]
            },
            "risk": "The dashboard observes the plugin's selected runtime; an ambient global npm command or a different external terminal version does not describe that selection.",
            "presence": {
                "command": "openspec",
                "locations": [
                    "managed-runtime"
                ]
            }
        },
        {
            "id": "ponytail-assets",
            "name": "Ponytail prompt",
            "usedBy": "Ponytail",
            "group": "bundled",
            "shape": "release",
            "pinned": "5.3.2",
            "source": {
                "kind": "github",
                "repository": "DietrichGebert/ponytail"
            },
            "owner": {
                "document": "packages/plugin-ponytail/ponytail.lock.json",
                "field": "upstream.version"
            },
            "update": {
                "class": "script",
                "command": "pnpm ponytail:update --version {target}",
                "followUp": [
                    "Set the `ponytail-assets` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Run `pnpm gen` and `pnpm build`.",
                    "Run `pnpm validate:repo`.",
                    "Commit the regenerated prompt and lock, then release the version."
                ]
            },
            "risk": "The always-on ruleset changes for every session; review the vendored prompt diff."
        },
        {
            "id": "answer-me-with-html",
            "name": "answer-me-with-html bundle",
            "usedBy": "Answer page",
            "group": "bundled",
            "shape": "commit",
            "pinned": "0cb929d89232ab64a70c96620410f026a43b087a",
            "source": {
                "kind": "github",
                "repository": "QingYunA/answer-me-with-html"
            },
            "owner": {
                "document": "dsh.json",
                "field": "installBundles.git[1]"
            },
            "update": {
                "class": "edit",
                "command": "Edit `dsh.json` and `install.ps1` (GitBundles): pin the bundle to {target}",
                "followUp": [
                    "Set the `answer-me-with-html` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Compare the new upstream SKILL.md with the adapter policy in `packages/plugin-answer-page/src/host/index.ts` and re-sync it.",
                    "Run `pnpm build`, `pnpm gen`, and `pnpm validate:repo`."
                ]
            },
            "risk": "The upstream skill and renderer change every visual answer; the DSH adapter policy and trigger must stay compatible."
        },
        {
            "id": "huashu-design",
            "name": "huashu-design bundle",
            "usedBy": "huashu-design",
            "group": "bundled",
            "shape": "commit",
            "pinned": "937113133ae446a69ea19d4ceed6cbd2ed3c7735",
            "source": {
                "kind": "github",
                "repository": "alchaincyf/huashu-design"
            },
            "owner": {
                "document": "dsh.json",
                "field": "installBundles.git[0]"
            },
            "update": {
                "class": "edit",
                "command": "Edit `dsh.json` and `install.ps1` (GitBundles): pin the bundle to {target}",
                "followUp": [
                    "Set the `huashu-design` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Compare the new upstream SKILL.md with the adapter description in `packages/plugin-huashu-design/src/host/index.ts` and re-sync it.",
                    "Run `pnpm build`, `pnpm gen`, and `pnpm validate:repo`."
                ]
            },
            "risk": "The upstream skill is Chinese-only; the adapter description and trigger words must move with the pin."
        },
        {
            "id": "dsh-notify-me",
            "name": "dsh-notify-me bundle",
            "usedBy": "Session notifications",
            "group": "bundled",
            "shape": "commit",
            "pinned": "7c76c685f199935f6740e4923e992036bc34a37c",
            "source": {
                "kind": "github",
                "repository": "chromoany/dsh-notify-me"
            },
            "owner": {
                "document": "dsh.json",
                "field": "installBundles.git[2]"
            },
            "update": {
                "class": "edit",
                "command": "Edit `dsh.json` and `install.ps1` (GitBundles): pin the bundle to {target}",
                "followUp": [
                    "Set the `dsh-notify-me` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Review the upstream notification and host-helper changes against the supported DSH range.",
                    "Run `pnpm gen` and `pnpm validate:repo`."
                ]
            },
            "risk": "The upstream bundle ships native Windows and macOS notification helpers and optional network push; review its version changes and DSH compatibility."
        },
        {
            "id": "hindsight-package",
            "name": "Hindsight coding agents",
            "usedBy": "Hindsight",
            "group": "bundled",
            "shape": "release",
            "pinned": "0.8.2",
            "source": {
                "kind": "npm",
                "package": "@vectorize-io/hindsight-coding-agents"
            },
            "owner": {
                "document": "packages/plugin-hindsight/package.json",
                "field": "dependencies"
            },
            "update": {
                "class": "edit",
                "command": "Edit the `@vectorize-io/hindsight-coding-agents` pin to {target} in `packages/plugin-hindsight/package.json`, then run `pnpm install`",
                "followUp": [
                    "Set the `hindsight-package` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Run `pnpm build`, `pnpm gen`, and `pnpm validate:repo`.",
                    "Release the version that carries the new pin."
                ]
            },
            "risk": "The memory row mounts the package's DSH entry point; a new major can change its configuration schema."
        },
        {
            "id": "hindsight-embed",
            "name": "hindsight-embed tool",
            "usedBy": "Hindsight",
            "group": "runtime",
            "shape": "release",
            "pinned": "1.1.0",
            "source": {
                "kind": "pypi",
                "package": "hindsight-embed"
            },
            "owner": {
                "document": "install.ps1",
                "field": "$ToolVersion and $ApiVersion"
            },
            "update": {
                "class": "edit",
                "command": "Edit `install.ps1` `$ToolVersion` and `$ApiVersion` to {target}, then run `install.ps1 -HindsightOnly`",
                "followUp": [
                    "Set the `hindsight-embed` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before rerunning the installer.",
                    "Change both `$ToolVersion` and `$ApiVersion` in `install.ps1`; the profile's `HINDSIGHT_EMBED_API_VERSION` must match.",
                    "Run the installer from an ordinary PowerShell window, not a Harness-hosted shell.",
                    "Confirm the pinned tool is installed, the daemon is healthy, and the profile API version matches the pin."
                ]
            },
            "risk": "The installer owns both version constants and the local daemon runtime; a mismatch leaves the daemon unable to connect, and a failed update leaves the previous tool installed.",
            "presence": {
                "command": "hindsight-embed",
                "locations": [
                    "home-bin",
                    "uv-tool-bin",
                    "uv-tool-venv",
                    "path"
                ]
            }
        },
        {
            "id": "fflate",
            "name": "fflate",
            "usedBy": "Hindsight",
            "group": "bundled",
            "shape": "release",
            "pinned": "0.8.3",
            "source": {
                "kind": "npm",
                "package": "fflate"
            },
            "owner": {
                "document": "packages/plugin-hindsight/package.json",
                "field": "dependencies"
            },
            "update": {
                "class": "edit",
                "command": "Edit the `fflate` pin to {target} in `packages/plugin-hindsight/package.json`, then run `pnpm install`",
                "followUp": [
                    "Set the `fflate` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Run `pnpm build`, `pnpm gen`, and `pnpm validate:repo`."
                ]
            },
            "risk": "The Hindsight export decompresses with it; a regression breaks memory import."
        },
        {
            "id": "ogg-opus-decoder",
            "name": "ogg-opus-decoder",
            "usedBy": "Telegram",
            "group": "bundled",
            "shape": "release",
            "pinned": "1.6.0",
            "source": {
                "kind": "npm",
                "package": "ogg-opus-decoder"
            },
            "owner": {
                "document": "packages/plugin-telegram/package.json",
                "field": "dependencies"
            },
            "update": {
                "class": "edit",
                "command": "Edit the `ogg-opus-decoder` pin to {target} in `packages/plugin-telegram/package.json`, then run `pnpm install`",
                "followUp": [
                    "Set the `ogg-opus-decoder` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Run `pnpm build`, `pnpm gen`, and `pnpm validate:repo`.",
                    "Run the Telegram media suite and verify a real voice note decodes to 16 kHz WAV."
                ]
            },
            "risk": "Telegram voice notes require OGG/Opus decoding into the WAV format accepted by DSH speech recognition; a broken decoder refuses voice input."
        },
        {
            "id": "yaml",
            "name": "yaml",
            "usedBy": "Selection sync",
            "group": "bundled",
            "shape": "release",
            "pinned": "2.9.1",
            "source": {
                "kind": "npm",
                "package": "yaml"
            },
            "owner": {
                "document": "packages/plugin-selection-sync/package.json",
                "field": "dependencies"
            },
            "update": {
                "class": "edit",
                "command": "Edit the `yaml` pin to {target} in `packages/plugin-selection-sync/package.json`, then run `pnpm install`",
                "followUp": [
                    "Set the `yaml` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Run `pnpm build`, `pnpm gen`, and `pnpm validate:repo`.",
                    "Run the selection-sync suite."
                ]
            },
            "risk": "Selection sync parses and writes profile YAML with it; a parser change can alter generated profile files."
        },
        {
            "id": "schemastery",
            "name": "Schemastery",
            "usedBy": "Coordinator",
            "group": "bundled",
            "shape": "release",
            "pinned": "3.18.5",
            "range": "~3.18.5",
            "source": {
                "kind": "npm",
                "package": "@deepseek-ai/schemastery"
            },
            "owner": {
                "document": "packages/plugin-coordinator/package.json",
                "field": "dependencies"
            },
            "update": {
                "class": "edit",
                "command": "Edit the `@deepseek-ai/schemastery` range to `~{target}` in the coordinator plugin manifest, then run `pnpm install`",
                "followUp": [
                    "Set the `schemastery` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` with range `~{target}` before regenerating.",
                    "Run `pnpm build`, `pnpm gen`, and `pnpm validate:repo`."
                ]
            },
            "risk": "The window follows the vendor's minor series; a widening needs a review of the schema use."
        },
        {
            "id": "dsh-engine",
            "name": "DeepSeek Harness",
            "usedBy": "App",
            "group": "engine",
            "shape": "range",
            "pinned": null,
            "range": ">=0.4.0-rc.1",
            "includePrerelease": true,
            "runtime": "dsh",
            "source": {
                "kind": "github",
                "repository": "deepseek-ai/deepseek-harness"
            },
            "owner": {
                "document": "dsh.json",
                "field": "enginesDsh"
            },
            "update": {
                "class": "machine",
                "command": "Update DeepSeek Harness to a runtime inside {range}",
                "followUp": [
                    "Restart the application after the update.",
                    "Run `pnpm validate:repo`."
                ]
            },
            "risk": "The app owns the runtime; an update outside the window is unsupported and is reported as needs attention, never as current.",
            "covers": {
                "@deepseek-ai/dsh-brand": "0.4.0-rc.1",
                "@deepseek-ai/dsh-sdk-protocol": "0.4.0-rc.1"
            }
        },
        {
            "id": "node",
            "name": "Node.js",
            "usedBy": "App",
            "group": "engine",
            "shape": "range",
            "pinned": null,
            "range": ">=24.22.3 <25",
            "runtime": "node",
            "source": {
                "kind": "nodejs"
            },
            "owner": {
                "document": "package.json",
                "field": "engines.node"
            },
            "update": {
                "class": "machine",
                "command": "Install a Node runtime inside {range}",
                "followUp": [
                    "Restart the application on the new runtime."
                ]
            },
            "risk": "A runtime outside the window is unsupported; the row turns current again without a release once the runtime moves back inside it."
        },
        {
            "id": "pnpm",
            "name": "pnpm",
            "usedBy": "Workspace",
            "group": "engine",
            "shape": "release",
            "pinned": "11.28.5",
            "range": ">=11.28.5 <12",
            "source": {
                "kind": "npm",
                "package": "pnpm"
            },
            "owner": {
                "document": "package.json",
                "field": "packageManager"
            },
            "update": {
                "class": "machine",
                "command": "npm install --global pnpm@{target}",
                "followUp": [
                    "Set the `pnpm` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Edit `package.json` `packageManager` to the same version.",
                    "Run `pnpm install` to regenerate the lockfile."
                ]
            },
            "risk": "The package manager pin moves with every workspace; an older pnpm cannot read the new lockfile."
        },
        {
            "id": "uv",
            "name": "uv",
            "usedBy": "Hindsight",
            "group": "runtime",
            "shape": "presence",
            "pinned": null,
            "source": {
                "kind": "github",
                "repository": "astral-sh/uv"
            },
            "owner": {
                "document": "docs/install.md",
                "field": "Prerequisites"
            },
            "update": {
                "class": "machine",
                "command": "Install uv from https://docs.astral.sh/uv/",
                "followUp": [
                    "Rerun `install.ps1` to provision the Hindsight runtime."
                ]
            },
            "risk": "The installer skips the Hindsight phase when uv is missing, with a warning and no profile change.",
            "presence": {
                "command": "uv",
                "locations": [
                    "path",
                    "home-bin"
                ]
            }
        },
        {
            "id": "rtk",
            "name": "rtk",
            "usedBy": "Guidance",
            "group": "runtime",
            "shape": "presence",
            "pinned": null,
            "source": {
                "kind": "github",
                "repository": "rtk-ai/rtk"
            },
            "owner": {
                "document": "docs/rtk.md",
                "field": "Install rtk first"
            },
            "update": {
                "class": "machine",
                "command": "Install rtk from the project installation guide (winget or Homebrew)",
                "followUp": [
                    "Run `rtk --version` and `rtk gain`."
                ]
            },
            "risk": "The guidance plugin keeps working without rtk; the model falls back to native commands.",
            "presence": {
                "command": "rtk",
                "locations": [
                    "path"
                ]
            }
        },
        {
            "id": "python",
            "name": "Python",
            "usedBy": "huashu-design",
            "group": "runtime",
            "shape": "presence",
            "pinned": null,
            "source": {
                "kind": "github",
                "repository": "python/cpython"
            },
            "owner": {
                "document": "docs/install.md",
                "field": "huashu-design"
            },
            "update": {
                "class": "machine",
                "command": "Install Python 3 from https://www.python.org/downloads/",
                "followUp": [
                    "Run `python -m playwright install chromium`."
                ]
            },
            "risk": "The huashu-design export scripts need it; a missing interpreter fails the export instead of the app.",
            "presence": {
                "command": "python",
                "locations": [
                    "path"
                ]
            }
        },
        {
            "id": "playwright",
            "name": "Playwright",
            "usedBy": "huashu-design",
            "group": "runtime",
            "shape": "presence",
            "pinned": null,
            "source": {
                "kind": "github",
                "repository": "microsoft/playwright"
            },
            "owner": {
                "document": "docs/install.md",
                "field": "huashu-design"
            },
            "update": {
                "class": "machine",
                "command": "pip install playwright, then python -m playwright install chromium",
                "followUp": [
                    "Verify a screenshot and a PPTX export."
                ]
            },
            "risk": "Screenshots and MP4 rendering need a Chromium Playwright can launch; the skill reports the missing capability.",
            "presence": {
                "command": "playwright",
                "locations": [
                    "path"
                ]
            }
        },
        {
            "id": "ffmpeg",
            "name": "ffmpeg",
            "usedBy": "huashu-design",
            "group": "runtime",
            "shape": "presence",
            "pinned": null,
            "source": {
                "kind": "github",
                "repository": "FFmpeg/FFmpeg"
            },
            "owner": {
                "document": "docs/install.md",
                "field": "huashu-design"
            },
            "update": {
                "class": "machine",
                "command": "Install ffmpeg and put it on PATH",
                "followUp": [
                    "Verify a video export with audio."
                ]
            },
            "risk": "Video export renders without audio when ffmpeg is missing; the skill reports the limit.",
            "presence": {
                "command": "ffmpeg",
                "locations": [
                    "path"
                ]
            }
        }
    ]
};
